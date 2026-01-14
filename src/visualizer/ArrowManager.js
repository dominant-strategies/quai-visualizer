import * as THREE from 'three';

/**
 * Optimized ArrowManager using batched LineSegments for efficient rendering.
 * Instead of creating individual Line2 objects per arrow, this uses a single
 * LineSegments mesh with a pre-allocated buffer that gets updated in-place.
 * 
 * This reduces draw calls from N (one per arrow) to 1 (single batch).
 */
export class ArrowManager {
  constructor(scene, maxArrows = 2000) {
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

    // Temp vectors for calculations
    this.tempVec3A = new THREE.Vector3();
    this.tempVec3B = new THREE.Vector3();

    // Initialize the batched geometry
    this._initBatchedGeometry();
  }

  /**
   * Initialize the batched LineSegments geometry with pre-allocated buffers
   */
  _initBatchedGeometry() {
    // Each arrow = 2 vertices (start and end point)
    // Each vertex = 3 floats (x, y, z)
    const vertexCount = this.maxArrows * 2;

    // Pre-allocate position buffer
    this.positions = new Float32Array(vertexCount * 3);

    // Pre-allocate color buffer for per-vertex colors
    this.colors = new Float32Array(vertexCount * 3);

    // Initialize all positions to far away (invisible)
    for (let i = 0; i < this.positions.length; i += 3) {
      this.positions[i] = -99999;     // x
      this.positions[i + 1] = -99999; // y
      this.positions[i + 2] = -99999; // z
    }

    // Initialize colors to default arrow color (cyan-ish)
    const defaultColor = new THREE.Color(0x00ffff);
    for (let i = 0; i < this.colors.length; i += 3) {
      this.colors[i] = defaultColor.r;
      this.colors[i + 1] = defaultColor.g;
      this.colors[i + 2] = defaultColor.b;
    }

    // Create buffer geometry
    this.geometry = new THREE.BufferGeometry();

    const positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', positionAttribute);

    const colorAttribute = new THREE.BufferAttribute(this.colors, 3);
    colorAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('color', colorAttribute);

    // Create material with vertex colors
    this.material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.7,
      linewidth: 1 // Note: linewidth only works on some platforms
    });

    // Create the single LineSegments mesh
    this.lineSegments = new THREE.LineSegments(this.geometry, this.material);
    this.lineSegments.frustumCulled = false;
    this.lineSegments.userData.isArrowBatch = true;

    this.scene.add(this.lineSegments);

    console.log(`✅ ArrowManager initialized with batched geometry (max ${this.maxArrows} arrows)`);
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
    const baseIndex = slotIndex * 6; // 2 vertices * 3 components
    this.positions[baseIndex] = -99999;
    this.positions[baseIndex + 1] = -99999;
    this.positions[baseIndex + 2] = -99999;
    this.positions[baseIndex + 3] = -99999;
    this.positions[baseIndex + 4] = -99999;
    this.positions[baseIndex + 5] = -99999;

    this.freeSlots.push(slotIndex);
  }

  /**
   * Set arrow positions in the buffer
   */
  _setArrowPositions(slotIndex, p0, p1) {
    const baseIndex = slotIndex * 6;

    // Start point
    this.positions[baseIndex] = p0.x;
    this.positions[baseIndex + 1] = p0.y;
    this.positions[baseIndex + 2] = p0.z;

    // End point
    this.positions[baseIndex + 3] = p1.x;
    this.positions[baseIndex + 4] = p1.y;
    this.positions[baseIndex + 5] = p1.z;
  }

  /**
   * Set arrow color in the buffer
   */
  _setArrowColor(slotIndex, color) {
    const baseIndex = slotIndex * 6;
    const c = new THREE.Color(color);

    // Both vertices get same color
    this.colors[baseIndex] = c.r;
    this.colors[baseIndex + 1] = c.g;
    this.colors[baseIndex + 2] = c.b;
    this.colors[baseIndex + 3] = c.r;
    this.colors[baseIndex + 4] = c.g;
    this.colors[baseIndex + 5] = c.b;
  }

  /**
   * Create or get an arrow between two points
   * @param {string} arrowId - Unique identifier
   * @param {Array} originalPoints - [{x,y,z}, {x,y,z}] - Original positions before scroll
   * @param {Array} currentPoints - [{x,y,z}, {x,y,z}] - Current adjusted positions
   * @param {Object} options
   * @param {number} options.color
   * @returns {boolean} - True if arrow was created/updated successfully
   */
  createArrow(arrowId, originalPoints, currentPoints, options) {
    const { color } = options;

    // Check if arrow already exists
    if (this.arrowData.has(arrowId)) {
      // Arrow exists, just update its current position
      const data = this.arrowData.get(arrowId);
      this._setArrowPositions(data.slotIndex, currentPoints[0], currentPoints[1]);
      this.geometry.attributes.position.needsUpdate = true;
      return true;
    }

    // Allocate a new slot
    const slotIndex = this._allocateSlot();
    if (slotIndex === -1) {
      return false;
    }

    // Store arrow data
    this.arrowData.set(arrowId, {
      slotIndex,
      originalPoints: [
        { x: originalPoints[0].x, y: originalPoints[0].y, z: originalPoints[0].z },
        { x: originalPoints[1].x, y: originalPoints[1].y, z: originalPoints[1].z }
      ]
    });

    // Set positions
    this._setArrowPositions(slotIndex, currentPoints[0], currentPoints[1]);

    // Set color
    this._setArrowColor(slotIndex, color);

    this.activeCount++;

    // Mark buffers for update
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;

    return true;
  }

  /**
   * Update all arrow positions based on scroll offset
   * @param {number} scrollOffset
   * @returns {string[]} Array of arrow IDs that were removed (off-screen)
   */
  updatePositions(scrollOffset) {
    const arrowsToRemove = [];
    let needsUpdate = false;

    // Use for...of instead of forEach (less GC pressure)
    for (const [arrowId, data] of this.arrowData) {
      const { slotIndex, originalPoints } = data;
      const p0 = originalPoints[0];
      const p1 = originalPoints[1];

      // Calculate new X positions based on scroll
      const newX0 = p0.x - scrollOffset;
      const newX1 = p1.x - scrollOffset;

      // Check if arrow is too far off-screen (cleanup)
      if (newX0 < -10000 && newX1 < -10000) {
        arrowsToRemove.push(arrowId);
        continue;
      }

      // OPTIMIZED: Only update X positions (indices 0 and 3) since Y/Z never change
      const baseIndex = slotIndex * 6;
      this.positions[baseIndex] = newX0;     // X of start point
      this.positions[baseIndex + 3] = newX1; // X of end point

      needsUpdate = true;
    }

    // Remove off-screen arrows
    for (let i = 0; i < arrowsToRemove.length; i++) {
      this.removeArrow(arrowsToRemove[i]);
    }

    // Update GPU buffer if positions changed
    if (needsUpdate) {
      this.geometry.attributes.position.needsUpdate = true;
    }

    return arrowsToRemove;
  }

  /**
   * Remove an arrow by ID
   * @param {string} arrowId
   */
  removeArrow(arrowId) {
    const data = this.arrowData.get(arrowId);
    if (data) {
      this._freeSlot(data.slotIndex);
      this.arrowData.delete(arrowId);
      this.activeCount--;
      this.geometry.attributes.position.needsUpdate = true;
    }
  }

  /**
   * Check if an arrow exists
   * @param {string} arrowId
   * @returns {boolean}
   */
  hasArrow(arrowId) {
    return this.arrowData.has(arrowId);
  }

  /**
   * Get all arrow IDs
   * @returns {string[]}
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

    this.arrowData.forEach((_, arrowId) => {
      const match = arrowId.match(/^arrow-(.+)-(.+)$/);
      if (match) {
        const [, parentId, childId] = match;
        if (!validBlockIds.has(parentId) || !validBlockIds.has(childId)) {
          toRemove.push(arrowId);
        }
      }
    });

    toRemove.forEach(arrowId => this.removeArrow(arrowId));
  }

  /**
   * Clear all arrows
   */
  clear() {
    this.arrowData.forEach((data, arrowId) => {
      this._freeSlot(data.slotIndex);
    });
    this.arrowData.clear();
    this.activeCount = 0;
    this.geometry.attributes.position.needsUpdate = true;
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
