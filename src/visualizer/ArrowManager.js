import * as THREE from 'three';

/**
 * GPU-Optimized ArrowManager using custom shaders for scroll transformation.
 * 
 * KEY OPTIMIZATION: Instead of updating arrow positions in JavaScript every frame,
 * we store original positions in a buffer attribute and apply scroll offset in the
 * vertex shader - exactly like we did for blocks.
 * 
 * This reduces per-frame CPU work from O(n) arrow updates to O(1) uniform update.
 */

// Vertex shader - applies scroll offset on GPU
const arrowVertexShader = /* glsl */`
  // Instance attributes
  attribute vec3 originalPosition;  // Original position before scroll
  attribute vec3 arrowColor;        // Per-vertex color
  
  // Uniforms
  uniform float uScrollOffset;
  
  // Varyings
  varying vec3 vColor;
  
  void main() {
    vColor = arrowColor;
    
    // Apply scroll offset to X position on GPU
    vec3 transformed = originalPosition;
    transformed.x -= uScrollOffset;
    
    gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  }
`;

// Fragment shader - simple color output
const arrowFragmentShader = /* glsl */`
  uniform float uOpacity;
  varying vec3 vColor;
  
  void main() {
    gl_FragColor = vec4(vColor, uOpacity);
  }
`;

/**
 * GPU-Optimized ArrowManager
 */
export class ArrowManager {
  constructor(scene, maxArrows = 100000) {
    this.scene = scene;
    this.maxArrows = maxArrows;

    // Arrow data tracking: Map<arrowId, { slotIndex, originalPoints }>
    this.arrowData = new Map();

    // Available slots for reuse (indices of freed arrows)
    this.freeSlots = [];

    // Current number of active arrows
    this.activeCount = 0;

    // Next slot to allocate if no free slots available
    this.nextSlot = 0;

    // Track scroll offset for dirty checking
    this.lastScrollOffset = 0;

    // Initialize the GPU-optimized geometry
    this._initGPUGeometry();
  }

  /**
   * Initialize GPU-optimized geometry with shader-based scroll
   */
  _initGPUGeometry() {
    // Each arrow = 2 vertices (start and end point)
    const vertexCount = this.maxArrows * 2;

    // Pre-allocate buffers
    this.originalPositions = new Float32Array(vertexCount * 3);
    this.colors = new Float32Array(vertexCount * 3);

    // Initialize all positions to far away (invisible)
    for (let i = 0; i < this.originalPositions.length; i += 3) {
      this.originalPositions[i] = -99999;
      this.originalPositions[i + 1] = -99999;
      this.originalPositions[i + 2] = -99999;
    }

    // Initialize colors to default arrow color (cyan-ish)
    for (let i = 0; i < this.colors.length; i += 3) {
      this.colors[i] = 0;     // R
      this.colors[i + 1] = 1; // G
      this.colors[i + 2] = 1; // B
    }

    // Create buffer geometry
    this.geometry = new THREE.BufferGeometry();

    // Original position attribute (for GPU scroll calculation)
    const posAttr = new THREE.BufferAttribute(this.originalPositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('originalPosition', posAttr);

    // Color attribute
    const colorAttr = new THREE.BufferAttribute(this.colors, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('arrowColor', colorAttr);

    // Also need to set position attribute for Three.js rendering
    // This will be a copy of originalPosition initially
    const positionAttr = new THREE.BufferAttribute(new Float32Array(this.originalPositions), 3);
    positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', positionAttr);

    // Create custom shader material
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uScrollOffset: { value: 0.0 },
        uOpacity: { value: 0.7 }
      },
      vertexShader: arrowVertexShader,
      fragmentShader: arrowFragmentShader,
      transparent: true,
      depthTest: true,
      depthWrite: false
    });

    // Create the single LineSegments mesh
    this.lineSegments = new THREE.LineSegments(this.geometry, this.material);
    this.lineSegments.frustumCulled = false;
    this.lineSegments.userData.isArrowBatch = true;

    this.scene.add(this.lineSegments);

    console.log(`✅ GPU-optimized ArrowManager initialized (max ${this.maxArrows} arrows)`);
  }

  /**
   * Get a slot index for a new arrow (reuse freed slots if available)
   */
  _allocateSlot() {
    if (this.freeSlots.length > 0) {
      return this.freeSlots.pop();
    }

    if (this.nextSlot >= this.maxArrows) {
      console.warn('ArrowManager: Max arrows reached, cannot allocate new slot');
      return -1;
    }

    return this.nextSlot++;
  }

  /**
   * Free a slot for reuse
   */
  _freeSlot(slotIndex) {
    // Move the arrow vertices far away to hide it
    const baseIndex = slotIndex * 6;
    for (let i = 0; i < 6; i++) {
      this.originalPositions[baseIndex + i] = -99999;
    }
    this.freeSlots.push(slotIndex);
  }

  /**
   * Set arrow positions in the buffer (original positions, not scroll-adjusted)
   */
  _setArrowPositions(slotIndex, p0, p1) {
    const baseIndex = slotIndex * 6;

    // Start point
    this.originalPositions[baseIndex] = p0.x;
    this.originalPositions[baseIndex + 1] = p0.y;
    this.originalPositions[baseIndex + 2] = p0.z;

    // End point
    this.originalPositions[baseIndex + 3] = p1.x;
    this.originalPositions[baseIndex + 4] = p1.y;
    this.originalPositions[baseIndex + 5] = p1.z;
  }

  /**
   * Set arrow color in the buffer
   */
  _setArrowColor(slotIndex, color) {
    const baseIndex = slotIndex * 6;
    
    // Parse color - avoid creating THREE.Color object for performance
    let r, g, b;
    if (typeof color === 'number') {
      r = ((color >> 16) & 255) / 255;
      g = ((color >> 8) & 255) / 255;
      b = (color & 255) / 255;
    } else {
      r = g = b = 1;
    }

    // Both vertices get same color
    this.colors[baseIndex] = r;
    this.colors[baseIndex + 1] = g;
    this.colors[baseIndex + 2] = b;
    this.colors[baseIndex + 3] = r;
    this.colors[baseIndex + 4] = g;
    this.colors[baseIndex + 5] = b;
  }

  /**
   * Create or get an arrow between two points
   * @param {string} arrowId - Unique identifier
   * @param {Array} originalPoints - [{x,y,z}, {x,y,z}] - Original positions before scroll
   * @param {Array} currentPoints - Currently unused, kept for API compatibility
   * @param {Object} options
   * @param {number} options.color
   * @returns {boolean} - True if arrow was created/updated successfully
   */
  createArrow(arrowId, originalPoints, currentPoints, options) {
    const { color } = options;

    // Check if arrow already exists
    if (this.arrowData.has(arrowId)) {
      return true; // Arrow already exists, no update needed for original positions
    }

    // Allocate a new slot
    const slotIndex = this._allocateSlot();
    if (slotIndex === -1) {
      return false;
    }

    // Store arrow data (only original points, no need for current)
    this.arrowData.set(arrowId, {
      slotIndex,
      originalPoints: [
        { x: originalPoints[0].x, y: originalPoints[0].y, z: originalPoints[0].z },
        { x: originalPoints[1].x, y: originalPoints[1].y, z: originalPoints[1].z }
      ]
    });

    // Set ORIGINAL positions (scroll is applied in shader)
    this._setArrowPositions(slotIndex, originalPoints[0], originalPoints[1]);

    // Set color
    this._setArrowColor(slotIndex, color);

    this.activeCount++;

    // Mark buffers for update
    this.geometry.attributes.originalPosition.needsUpdate = true;
    this.geometry.attributes.arrowColor.needsUpdate = true;

    return true;
  }

  /**
   * GPU OPTIMIZATION: Update scroll offset via shader uniform - O(1) operation!
   * @param {number} scrollOffset
   * @returns {string[]} Array of arrow IDs that were removed (off-screen)
   */
  updatePositions(scrollOffset) {
    // Early exit if scroll hasn't changed
    if (Math.abs(scrollOffset - this.lastScrollOffset) < 0.001) {
      return [];
    }
    this.lastScrollOffset = scrollOffset;

    // GPU OPTIMIZATION: Single uniform update instead of iterating all arrows
    this.material.uniforms.uScrollOffset.value = scrollOffset;

    // Periodic cleanup of off-screen arrows (every ~60 frames worth of scroll)
    // This is O(n) but runs infrequently
    const cleanupThreshold = 1000; // Only cleanup when scroll has moved significantly
    if (scrollOffset > cleanupThreshold && scrollOffset % 500 < 1) {
      return this._cleanupOffscreenArrows(scrollOffset);
    }

    return [];
  }

  /**
   * Cleanup arrows that are too far off-screen (runs infrequently)
   */
  _cleanupOffscreenArrows(scrollOffset) {
    const arrowsToRemove = [];
    const offScreenThreshold = -10000;

    // Use iterator to avoid array allocation
    const iterator = this.arrowData.entries();
    let result = iterator.next();
    
    while (!result.done) {
      const [arrowId, data] = result.value;
      const p0 = data.originalPoints[0];
      const p1 = data.originalPoints[1];

      // Check if arrow is too far off-screen after scroll
      const screenX0 = p0.x - scrollOffset;
      const screenX1 = p1.x - scrollOffset;

      if (screenX0 < offScreenThreshold && screenX1 < offScreenThreshold) {
        arrowsToRemove.push(arrowId);
      }

      result = iterator.next();
    }

    // Remove off-screen arrows
    for (let i = 0; i < arrowsToRemove.length; i++) {
      this.removeArrow(arrowsToRemove[i]);
    }

    if (arrowsToRemove.length > 0) {
      this.geometry.attributes.originalPosition.needsUpdate = true;
    }

    return arrowsToRemove;
  }

  /**
   * Remove an arrow by ID
   */
  removeArrow(arrowId) {
    const data = this.arrowData.get(arrowId);
    if (data) {
      this._freeSlot(data.slotIndex);
      this.arrowData.delete(arrowId);
      this.activeCount--;
      this.geometry.attributes.originalPosition.needsUpdate = true;
    }
  }

  /**
   * Check if an arrow exists
   */
  hasArrow(arrowId) {
    return this.arrowData.has(arrowId);
  }

  /**
   * Get all arrow IDs - avoid if possible, creates array
   */
  getArrowIds() {
    return Array.from(this.arrowData.keys());
  }

  /**
   * Remove arrows for blocks that no longer exist
   * @param {Set<string>} validBlockIds - Set of block IDs that still exist
   */
  removeOrphanedArrows(validBlockIds) {
    const toRemove = [];

    // Use iterator instead of forEach
    const iterator = this.arrowData.keys();
    let result = iterator.next();
    
    while (!result.done) {
      const arrowId = result.value;
      const match = arrowId.match(/^arrow-(.+)-(.+)$/);
      if (match) {
        const [, parentId, childId] = match;
        if (!validBlockIds.has(parentId) || !validBlockIds.has(childId)) {
          toRemove.push(arrowId);
        }
      }
      result = iterator.next();
    }

    for (let i = 0; i < toRemove.length; i++) {
      this.removeArrow(toRemove[i]);
    }
  }

  /**
   * Clear all arrows
   */
  clear() {
    const iterator = this.arrowData.values();
    let result = iterator.next();
    
    while (!result.done) {
      this._freeSlot(result.value.slotIndex);
      result = iterator.next();
    }
    
    this.arrowData.clear();
    this.activeCount = 0;
    this.geometry.attributes.originalPosition.needsUpdate = true;
  }

  /**
   * Get statistics for debugging
   */
  getStats() {
    return {
      activeArrows: this.activeCount,
      maxArrows: this.maxArrows,
      usedSlots: this.nextSlot,
      freeSlots: this.freeSlots.length
    };
  }

  /**
   * Dispose all resources
   */
  dispose() {
    this.clear();

    if (this.lineSegments) {
      this.scene.remove(this.lineSegments);
    }

    if (this.geometry) {
      this.geometry.dispose();
    }

    if (this.material) {
      this.material.dispose();
    }

    this.arrowData.clear();
    this.freeSlots = [];
  }
}
