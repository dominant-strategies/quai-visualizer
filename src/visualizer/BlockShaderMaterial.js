import * as THREE from 'three';

/**
 * Creates a high-performance shader material for instanced blocks.
 * 
 * Key optimizations:
 * 1. Scroll offset applied on GPU instead of CPU matrix updates
 * 2. Spawn animation (pop effect) computed on GPU
 * 
 * This reduces per-frame CPU work from O(n) to O(1).
 */

// Vertex shader - transforms positions on GPU with spawn animation
const blockVertexShader = /* glsl */`
  // Instance attributes (per-instance data, uploaded once when block is added)
  attribute vec3 instanceOriginalPosition;
  attribute float instanceSize;
  attribute float instanceSpawnTime;  // When the block was spawned (seconds)
  
  // Uniforms (updated once per frame)
  uniform float uScrollOffset;
  uniform float uTime;              // Current time for animation
  uniform float uSpawnDuration;     // How long the spawn animation lasts
  
  // Varyings for fragment shader
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vWorldPosition;
  
  // Smooth elastic ease-out for pop effect (settles properly at 1.0)
  // Uses a dampened oscillation that guarantees convergence
  float popEase(float t) {
    // Clamp to ensure we never exceed 1.0
    t = clamp(t, 0.0, 1.0);
    
    // Quick exit for completed animations
    if (t >= 0.99) return 1.0;
    if (t <= 0.0) return 0.0;
    
    // Elastic with quick damping - overshoots slightly then settles
    float decay = exp(-5.0 * t);  // Fast decay
    float oscillation = cos(t * 12.0);  // Oscillation
    return 1.0 - decay * oscillation * (1.0 - t);
  }
  
  void main() {
    // Calculate spawn animation progress (0 to 1, then stays at 1)
    float timeSinceSpawn = uTime - instanceSpawnTime;
    
    // SAFEGUARD: If block is already old (spawned more than 2 seconds ago), skip animation entirely
    // This prevents re-animation of existing blocks when buffers are updated
    float animatedScale = 1.0;
    if (timeSinceSpawn < uSpawnDuration) {
      // Still animating - apply pop easing
      float spawnProgress = clamp(timeSinceSpawn / uSpawnDuration, 0.0, 1.0);
      animatedScale = popEase(spawnProgress);
    }
    // else: timeSinceSpawn >= duration, keep scale at 1.0
    
    // Final size = target size * animation scale
    float finalSize = instanceSize * animatedScale;
    
    // Scale the vertex by animated size
    vec3 transformed = position * finalSize;
    
    // Apply instance position with scroll offset on X axis
    transformed.x += instanceOriginalPosition.x - uScrollOffset;
    transformed.y += instanceOriginalPosition.y;
    transformed.z += instanceOriginalPosition.z;
    
    // Transform normal for lighting (no rotation, just need to normalize)
    vNormal = normalize(normalMatrix * normal);
    
    // Calculate view-space position for specular
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vViewPosition = -mvPosition.xyz;
    vWorldPosition = transformed;
    
    gl_Position = projectionMatrix * mvPosition;
  }
`;

// Fragment shader - Phong-style lighting matching MeshStandardMaterial appearance
const blockFragmentShader = /* glsl */`
  uniform vec3 uColor;
  uniform vec3 uEmissive;
  uniform float uEmissiveIntensity;
  uniform float uMetalness;
  uniform float uRoughness;
  
  // Lighting uniforms
  uniform vec3 uAmbientColor;
  uniform float uAmbientIntensity;
  uniform vec3 uDirLightDirection;
  uniform vec3 uDirLightColor;
  uniform float uDirLightIntensity;
  
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vWorldPosition;
  
  void main() {
    vec3 normal = normalize(vNormal);
    vec3 viewDir = normalize(vViewPosition);
    
    // Ambient lighting
    vec3 ambient = uAmbientColor * uAmbientIntensity * uColor;
    
    // Diffuse (Lambertian)
    float NdotL = max(dot(normal, uDirLightDirection), 0.0);
    vec3 diffuse = uColor * uDirLightColor * NdotL * uDirLightIntensity;
    
    // Specular (Blinn-Phong)
    vec3 halfDir = normalize(uDirLightDirection + viewDir);
    float shininess = mix(32.0, 256.0, 1.0 - uRoughness);
    float spec = pow(max(dot(normal, halfDir), 0.0), shininess);
    vec3 specular = uDirLightColor * spec * (0.2 + uMetalness * 0.4) * uDirLightIntensity;
    
    // Emissive
    vec3 emissive = uEmissive * uEmissiveIntensity;
    
    // Final color
    vec3 finalColor = ambient + diffuse*0.4 + specular*0.7 + emissive*0.7;
    
    // Desaturate slightly for a more pale/muted look
    float luminance = dot(finalColor, vec3(0.299, 0.587, 0.114));
    finalColor = mix(finalColor, vec3(luminance), 0.15); // 15% desaturation
    
    gl_FragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
  }
`;

// Depth vertex shader - for shadow map rendering
// Must apply the SAME transforms as the main vertex shader so shadows match positions
const blockDepthVertexShader = /* glsl */`
  // Instance attributes (per-instance data)
  attribute vec3 instanceOriginalPosition;
  attribute float instanceSize;
  attribute float instanceSpawnTime;
  
  // Uniforms (updated once per frame)
  uniform float uScrollOffset;
  uniform float uTime;
  uniform float uSpawnDuration;
  
  // Smooth elastic ease-out for pop effect (same as main shader)
  float popEase(float t) {
    t = clamp(t, 0.0, 1.0);
    if (t >= 0.99) return 1.0;
    if (t <= 0.0) return 0.0;
    float decay = exp(-5.0 * t);
    float oscillation = cos(t * 12.0);
    return 1.0 - decay * oscillation * (1.0 - t);
  }
  
  void main() {
    // Calculate spawn animation progress (same as main shader)
    float timeSinceSpawn = uTime - instanceSpawnTime;
    
    float animatedScale = 1.0;
    if (timeSinceSpawn < uSpawnDuration) {
      float spawnProgress = clamp(timeSinceSpawn / uSpawnDuration, 0.0, 1.0);
      animatedScale = popEase(spawnProgress);
    }
    
    // Final size = target size * animation scale
    float finalSize = instanceSize * animatedScale;
    
    // Scale the vertex by animated size
    vec3 transformed = position * finalSize;
    
    // Apply instance position with scroll offset on X axis
    transformed.x += instanceOriginalPosition.x - uScrollOffset;
    transformed.y += instanceOriginalPosition.y;
    transformed.z += instanceOriginalPosition.z;
    
    // Apply model-view-projection for depth
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

// Depth fragment shader - simple depth output
const blockDepthFragmentShader = /* glsl */`
  void main() {
    gl_FragColor = vec4(vec3(gl_FragCoord.z), 1.0);
  }
`;

/**
 * Creates a block shader material with GPU-side scroll transforms and spawn animation.
 * 
 * @param {number} color - Hex color for the block
 * @param {Object} options - Material options
 * @returns {THREE.ShaderMaterial}
 */
export function createBlockShaderMaterial(color, options = {}) {
  const {
    metalness = 0.2,
    roughness = 0.7,
    emissive = 0x000000,
    emissiveIntensity = 0.0,
    spawnDuration = 0.4  // Duration of spawn animation in seconds
  } = options;

  return new THREE.ShaderMaterial({
    uniforms: {
      // Scroll offset - updated once per frame
      uScrollOffset: { value: 0.0 },
      
      // Time for animations - updated once per frame
      uTime: { value: 0.0 },
      uSpawnDuration: { value: spawnDuration },
      
      // Material properties
      uColor: { value: new THREE.Color(color) },
      uEmissive: { value: new THREE.Color(emissive) },
      uEmissiveIntensity: { value: emissiveIntensity },
      uMetalness: { value: metalness },
      uRoughness: { value: roughness },
      
      // Lighting (matching scene lights)
      uAmbientColor: { value: new THREE.Color(0xffffff) },
      uAmbientIntensity: { value: 0.8 },
      uDirLightDirection: { value: new THREE.Vector3(100, 200, 100).normalize() },
      uDirLightColor: { value: new THREE.Color(0xffffff) },
      uDirLightIntensity: { value: 1.2 }
    },
    vertexShader: blockVertexShader,
    fragmentShader: blockFragmentShader,
    side: THREE.FrontSide,
    depthTest: true,
    depthWrite: true
  });
}

/**
 * Updates the scroll offset uniform on a block shader material.
 */
export function updateScrollOffset(material, scrollOffset) {
  if (material && material.uniforms && material.uniforms.uScrollOffset) {
    material.uniforms.uScrollOffset.value = scrollOffset;
  }
}

/**
 * Updates the time uniform for spawn animations.
 */
export function updateTime(material, time) {
  if (material && material.uniforms && material.uniforms.uTime) {
    material.uniforms.uTime.value = time;
  }
}

/**
 * Updates material color (for theme switching).
 */
export function updateMaterialColor(material, color, options = {}) {
  if (!material || !material.uniforms) return;
  
  material.uniforms.uColor.value.setHex(color);
  
  if (options.emissive !== undefined) {
    material.uniforms.uEmissive.value.setHex(options.emissive);
  }
  if (options.emissiveIntensity !== undefined) {
    material.uniforms.uEmissiveIntensity.value = options.emissiveIntensity;
  }
  if (options.metalness !== undefined) {
    material.uniforms.uMetalness.value = options.metalness;
  }
  if (options.roughness !== undefined) {
    material.uniforms.uRoughness.value = options.roughness;
  }
}

/**
 * Creates an InstancedBufferGeometry with custom attributes for GPU-side transforms.
 * Includes spawn time attribute for pop animation.
 * 
 * @param {THREE.BufferGeometry} baseGeometry - The base geometry (e.g., BoxGeometry)
 * @param {number} maxInstances - Maximum number of instances to pre-allocate
 * @returns {THREE.InstancedBufferGeometry}
 */
export function createInstancedBlockGeometry(baseGeometry, maxInstances) {
  const instancedGeometry = new THREE.InstancedBufferGeometry();
  
  // Clone base geometry attributes
  instancedGeometry.index = baseGeometry.index.clone();
  instancedGeometry.setAttribute('position', baseGeometry.attributes.position.clone());
  instancedGeometry.setAttribute('normal', baseGeometry.attributes.normal.clone());
  
  // Pre-allocate instance attribute buffers
  const originalPositions = new Float32Array(maxInstances * 3);
  const sizes = new Float32Array(maxInstances);
  const spawnTimes = new Float32Array(maxInstances);
  
  // Initialize spawn times to very far in the past (will show as fully animated)
  // Using -1e9 ensures these can never accidentally trigger animation
  // (performance.now()/1000 will never get close to this value)
  for (let i = 0; i < maxInstances; i++) {
    spawnTimes[i] = -1e9;
  }
  
  // Create instance buffer attributes
  const positionAttribute = new THREE.InstancedBufferAttribute(originalPositions, 3);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  instancedGeometry.setAttribute('instanceOriginalPosition', positionAttribute);
  
  const sizeAttribute = new THREE.InstancedBufferAttribute(sizes, 1);
  sizeAttribute.setUsage(THREE.DynamicDrawUsage);
  instancedGeometry.setAttribute('instanceSize', sizeAttribute);
  
  // NEW: Spawn time attribute for pop animation
  const spawnTimeAttribute = new THREE.InstancedBufferAttribute(spawnTimes, 1);
  spawnTimeAttribute.setUsage(THREE.DynamicDrawUsage);
  instancedGeometry.setAttribute('instanceSpawnTime', spawnTimeAttribute);
  
  instancedGeometry.instanceCount = 0;
  
  return instancedGeometry;
}

/**
 * Creates a depth material for shadow casting.
 * This material applies the same scroll and spawn transforms as the main material
 * so shadows match the visible block positions.
 * 
 * @param {Object} options - Material options
 * @returns {THREE.ShaderMaterial}
 */
export function createBlockDepthMaterial(options = {}) {
  const {
    spawnDuration = 0.4
  } = options;

  return new THREE.ShaderMaterial({
    uniforms: {
      // Same uniforms as main material for consistent transforms
      uScrollOffset: { value: 0.0 },
      uTime: { value: 0.0 },
      uSpawnDuration: { value: spawnDuration }
    },
    vertexShader: blockDepthVertexShader,
    fragmentShader: blockDepthFragmentShader,
    side: THREE.FrontSide,
    depthTest: true,
    depthWrite: true
  });
}
