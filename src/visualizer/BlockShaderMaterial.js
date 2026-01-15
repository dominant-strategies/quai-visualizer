import * as THREE from 'three';

/**
 * Creates a high-performance shader material for instanced blocks.
 * 
 * Key optimization: Instead of updating instanceMatrix every frame on CPU,
 * we store originalPosition and size as instance attributes (uploaded once),
 * and apply scroll offset in the vertex shader using a single uniform.
 * 
 * This reduces per-frame CPU work from O(n) matrix updates to O(1) uniform set.
 */

// Vertex shader - transforms positions on GPU
const blockVertexShader = /* glsl */`
  // Instance attributes (per-instance data, uploaded once when block is added)
  attribute vec3 instanceOriginalPosition;
  attribute float instanceSize;
  
  // Uniforms (updated once per frame)
  uniform float uScrollOffset;
  
  // Varyings for fragment shader
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vWorldPosition;
  
  void main() {
    // Scale the vertex by instance size (box is unit size, scale to actual block size)
    vec3 transformed = position * instanceSize;
    
    // Apply instance position with scroll offset on X axis
    // This is the key optimization: scroll computation happens on GPU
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
    float shininess = mix(8.0, 128.0, 1.0 - uRoughness);
    float spec = pow(max(dot(normal, halfDir), 0.0), shininess);
    vec3 specular = uDirLightColor * spec * uMetalness * uDirLightIntensity * 0.5;
    
    // Emissive
    vec3 emissive = uEmissive * uEmissiveIntensity;
    
    // Final color
    vec3 finalColor = ambient + diffuse + specular + emissive;
    
    // Simple tone mapping
    finalColor = finalColor / (finalColor + vec3(1.0));
    
    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

/**
 * Creates a block shader material with GPU-side scroll transforms.
 * 
 * @param {number} color - Hex color for the block
 * @param {Object} options - Material options
 * @param {number} options.metalness - Metalness value (0-1)
 * @param {number} options.roughness - Roughness value (0-1)
 * @param {number} options.emissive - Emissive color (hex)
 * @param {number} options.emissiveIntensity - Emissive intensity
 * @returns {THREE.ShaderMaterial}
 */
export function createBlockShaderMaterial(color, options = {}) {
  const {
    metalness = 0.2,
    roughness = 0.7,
    emissive = 0x000000,
    emissiveIntensity = 0.0
  } = options;

  return new THREE.ShaderMaterial({
    uniforms: {
      // Scroll offset - updated once per frame
      uScrollOffset: { value: 0.0 },
      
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
    // Ensure proper depth testing
    depthTest: true,
    depthWrite: true
  });
}

/**
 * Updates the scroll offset uniform on a block shader material.
 * This is the only per-frame update needed - O(1) instead of O(n).
 * 
 * @param {THREE.ShaderMaterial} material 
 * @param {number} scrollOffset 
 */
export function updateScrollOffset(material, scrollOffset) {
  if (material && material.uniforms && material.uniforms.uScrollOffset) {
    material.uniforms.uScrollOffset.value = scrollOffset;
  }
}

/**
 * Updates material color (for theme switching).
 * 
 * @param {THREE.ShaderMaterial} material 
 * @param {number} color - Hex color
 * @param {Object} options - Optional emissive settings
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
 * 
 * @param {THREE.BufferGeometry} baseGeometry - The base geometry (e.g., BoxGeometry)
 * @param {number} maxInstances - Maximum number of instances to pre-allocate
 * @returns {THREE.InstancedBufferGeometry}
 */
export function createInstancedBlockGeometry(baseGeometry, maxInstances) {
  const instancedGeometry = new THREE.InstancedBufferGeometry();
  
  // IMPORTANT: Clone base geometry attributes to avoid sharing buffer references
  // Each instanced geometry gets its own copy of the vertex data
  instancedGeometry.index = baseGeometry.index.clone();
  instancedGeometry.setAttribute('position', baseGeometry.attributes.position.clone());
  instancedGeometry.setAttribute('normal', baseGeometry.attributes.normal.clone());
  
  // Pre-allocate instance attribute buffers
  // These are written to when blocks are added, not every frame
  const originalPositions = new Float32Array(maxInstances * 3);
  const sizes = new Float32Array(maxInstances);
  
  // Create instance buffer attributes with dynamic usage (they update when blocks are added/removed)
  const positionAttribute = new THREE.InstancedBufferAttribute(originalPositions, 3);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  instancedGeometry.setAttribute('instanceOriginalPosition', positionAttribute);
  
  const sizeAttribute = new THREE.InstancedBufferAttribute(sizes, 1);
  sizeAttribute.setUsage(THREE.DynamicDrawUsage);
  instancedGeometry.setAttribute('instanceSize', sizeAttribute);
  
  // Set initial instance count to 0
  instancedGeometry.instanceCount = 0;
  
  return instancedGeometry;
}
