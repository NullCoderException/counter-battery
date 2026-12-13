# Research: Three.js Deformable Heightmap Terrain & Crater Rendering

**Target context:** Counter-Battery — 3D turn-based artillery game built with Vite, TypeScript, vanilla Three.js (WebGL2, `r163+`), and a pure-TS `src/sim/` module (zero Three.js imports).

---

## Recommended Pattern for Counter-Battery v1

1. **Resolution & Topology:** Start with an **indexed `128 × 128` segment `PlaneGeometry`** (`129 × 129 = 16,641` vertices, `32,768` triangles, `Uint16` index buffer, `< 1 MB` total GPU memory), rotated once at creation with `geometry.rotateX(-Math.PI / 2)`. Never call `.toNonIndexed()`—indexed geometry keeps a **1:1 vertex-index mapping** (`idx = iz * cols + ix`) with `src/sim/`'s `Float32Array` heightmap and uses ~6× fewer vertices.
2. **Exact Sim/Render Triangulation Parity:** In `src/sim/`, sample height using the exact `PlaneGeometry` diagonal (**`b–d`**, splitting each cell along `u + v = 1`), NOT bilinear interpolation or the opposite diagonal. This prevents tanks/artillery from floating or clipping on steep crater rims and guarantees ballistic impact coordinates match the rendered mesh.
3. **Deformation & GPU Sync:** Mark `position`, `normal`, and `color` attributes with `.setUsage(THREE.DynamicDrawUsage)`. On each discrete crater event from `src/sim/` (with dirty grid bounds `{ minX, maxX, minZ, maxZ }`), update `position` Y values and `color` (in **linear-sRGB** via `THREE.Color`) for the affected cells, recompute normals (either local dirty-rect + 1-cell border or `geometry.computeVertexNormals()`), upload via `addUpdateRange` (bounding row-band) or full `needsUpdate = true`, and **always call `geometry.computeBoundingBox()` and `geometry.computeBoundingSphere()`** so frustum culling and `Raycaster` never miss deepened craters or raised rims.
4. **Stylized Tabletop Diorama Shading:** Use `MeshStandardMaterial` with `flatShading: true` + `vertexColors: true`. In WebGL2, `flatShading: true` derives crisp faceted normals per fragment via `dFdx`/`dFdy` on `vViewPosition` without un-indexing the mesh. Layer **optional `fwidth(vWorldY)` elevation contour lines** via `material.onBeforeCompile` + `customProgramCacheKey`—contours automatically bend around newly blasted craters with zero extra geometry or CPU work.
5. **Ground Picking:** Standard Three.js `Raycaster` is fast enough on `64×64`–`128×128` for discrete clicks and throttled hover (`32,768` triangles; skip `three-mesh-bvh` for v1). If continuous per-frame pointermove hover on `128×128+` ever shows measurable CPU time, add a pure-TS grid DDA ray-heightmap marcher in `src/sim/` (zero external deps, O(√N) cells, zero BVH refit cost) or `three-mesh-bvh` with `boundsTree.refit()`.

---

## 1. Geometry & Crater Mutation Strategy

### 1.1 `PlaneGeometry` Vertex Layout, Rotation, and Triangulation Winding

In Three.js source (`src/geometries/PlaneGeometry.js`), `new THREE.PlaneGeometry(width, height, widthSegments, heightSegments)` builds a regular grid in the XY plane facing `+Z` (`normals = (0, 0, 1)`) using `gridX1 = widthSegments + 1` and `gridY1 = heightSegments + 1` vertices:

```js
// mrdoob/three.js: src/geometries/PlaneGeometry.js
for ( let iy = 0; iy < gridY1; iy ++ ) {
    const y = iy * segment_height - height_half;
    for ( let ix = 0; ix < gridX1; ix ++ ) {
        const x = ix * segment_width - width_half;
        vertices.push( x, - y, 0 );
        normals.push( 0, 0, 1 );
        uvs.push( ix / gridX, 1 - ( iy / gridY ) );
    }
}

for ( let iy = 0; iy < gridY; iy ++ ) {
    for ( let ix = 0; ix < gridX; ix ++ ) {
        const a = ix + gridX1 * iy;
        const b = ix + gridX1 * ( iy + 1 );
        const c = ( ix + 1 ) + gridX1 * ( iy + 1 );
        const d = ( ix + 1 ) + gridX1 * iy;

        indices.push( a, b, d );
        indices.push( b, c, d );
    }
}
```
*Source: [`src/geometries/PlaneGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/geometries/PlaneGeometry.js), [`PlaneGeometry` docs](https://threejs.org/docs/#api/en/geometries/PlaneGeometry).*

Rotating the geometry once into the horizontal XZ ground plane via `geometry.rotateX(-Math.PI / 2)` (the same idiom used in Three.js's official [`examples/webgl_geometry_terrain_raycast.html`](https://github.com/mrdoob/three.js/blob/dev/examples/webgl_geometry_terrain_raycast.html)) transforms `(x, -y, 0)` to `(x, 0, +y)` and normal `(0, 0, 1)` to `(0, +1, 0)`:

- **`ix ∈ [0..gridX]`** maps monotonically to world **`X ∈ [-width/2, +width/2]`**
- **`iz = iy ∈ [0..gridZ]`** maps monotonically to world **`Z ∈ [-depth/2, +depth/2]`** (no row flip!)
- **Row-major vertex index:** `vertexIdx = iz * (gridX + 1) + ix` matches a flat `Float32Array` heightmap `heights[iz * cols + ix]` 1-to-1.
- **Exact cell triangulation (`b–d` diagonal):** For cell `(ix, iz)` with local fractional offsets `u ∈ [0, 1]` (along `+X`) and `v ∈ [0, 1]` (along `+Z`), the four corners are:
  - `a = (ix, iz)` at `(0, 0)` (NW)
  - `b = (ix, iz + 1)` at `(0, 1)` (SW)
  - `c = (ix + 1, iz + 1)` at `(1, 1)` (SE)
  - `d = (ix + 1, iz)` at `(1, 0)` (NE)
- The two front-facing (`+Y` normal) triangles are:
  1. **`(a, b, d)`** covering **`u + v <= 1`**:
     `h(u, v) = (1 - u - v) * h_a + u * h_d + v * h_b`
  2. **`(b, c, d)`** covering **`u + v > 1`**:
     `h(u, v) = (u + v - 1) * h_c + (1 - u) * h_b + (1 - v) * h_d`

Matching this exact `b–d` split in `src/sim/` guarantees zero discrepancy between simulated impact points / unit chassis grounding and the rendered low-poly triangles.

### 1.2 Indexed vs. `toNonIndexed()`

`BufferGeometry.toNonIndexed()` duplicates shared vertices so every triangle owns 3 unshared vertices ([`BufferGeometry` docs](https://threejs.org/docs/#api/en/core/BufferGeometry), [`src/core/BufferGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/core/BufferGeometry.js)):

| Aspect | Indexed `PlaneGeometry` | Non-Indexed (`toNonIndexed()`) |
| :--- | :--- | :--- |
| Vertex count for `N×N` | `(N + 1)²` | `6 × N²` (~6× more vertices) |
| Syncing 1 heightmap cell `(ix, iz)` | Write 1 vertex: `pos.setY(iz * cols + ix, h)` | Must find & update up to 6 duplicated triangle vertices |
| Flat-shaded lighting | Identical via `material.flatShading = true` (`dFdx`/`dFdy`) | Via `computeVertexNormals()` face normals |
| Vertex color behavior | Smoothly interpolated across each triangle | Allows hard per-triangle solid face colors |
| `Uint16` vs `Uint32` index buffer | Automatic in `setIndex()`: `Uint16` up to 65,535 vertices (`≤ 255×255`), `Uint32` above | No index buffer, but 6× larger vertex attributes |

*Sources: [`src/core/BufferGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/core/BufferGeometry.js), [`BufferGeometry.setIndex`](https://threejs.org/docs/#api/en/core/BufferGeometry).*

**Verdict:** Keep `PlaneGeometry` **indexed**. You get crisp faceted lighting via `flatShading: true` without paying the 6× memory/upload tax or losing 1:1 heightmap indexing.

### 1.3 `BufferAttribute` Updates: `needsUpdate`, `DynamicDrawUsage`, and `addUpdateRange`

- **Usage hint:** Call `attribute.setUsage(THREE.DynamicDrawUsage)` on `position`, `normal`, and `color` before the first render. This passes `gl.DYNAMIC_DRAW` to `gl.bufferData()`, hinting to the WebGL2 driver that buffer contents will be respecified repeatedly ([`BufferAttribute.setUsage`](https://threejs.org/docs/#api/en/core/BufferAttribute), [BufferAttributeUsage constants](https://threejs.org/docs/#api/en/constants/BufferAttributeUsage), [MDN `WebGLRenderingContext.bufferData()`](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/bufferData)).
- **Buffer reallocation rule:** You cannot grow/shrink an existing `BufferAttribute`'s typed array after creation; mutate the pre-allocated array in place and set `attribute.needsUpdate = true` ([Three.js Manual: How to update things](https://threejs.org/docs/#manual/en/introduction/How-to-update-things)).
- **Partial uploads (`addUpdateRange` / `clearUpdateRanges`):** Since Three.js **r159**, the legacy single `updateRange` property was replaced by `updateRanges` managed via `attribute.addUpdateRange(start, count)` and `attribute.clearUpdateRanges()`, where `start` and `count` are **element (float) indices**, not vertex indices ([Migration Guide](https://github.com/mrdoob/three.js/wiki/Migration-Guide), [`BufferAttribute` docs](https://threejs.org/docs/#api/en/core/BufferAttribute), [`src/core/BufferAttribute.js`](https://github.com/mrdoob/three.js/blob/dev/src/core/BufferAttribute.js)).
- **How Three.js uploads under the hood:** In [`src/renderers/webgl/WebGLAttributes.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/webgl/WebGLAttributes.js), when `updateRanges` is empty, Three.js calls `gl.bufferSubData(bufferType, 0, array)` (full upload). When `updateRanges` is populated, Three.js sorts and merges overlapping/adjacent ranges, invokes WebGL2's 5-argument `gl.bufferSubData(target, start * BYTES_PER_ELEMENT, array, start, count)` (avoiding typed-array `.subarray()` allocation — see [MDN `WebGL2RenderingContext.bufferSubData()`](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/bufferSubData)), and automatically clears `updateRanges` once uploaded.
- **Practical caveat for 2D crater rects:** Because vertices are stored row-major, a 2D dirty rect `[minX..maxX] × [minZ..maxZ]` spans `R = maxZ - minZ + 1` non-contiguous row slices. Rather than pushing `R` tiny ranges (multiple `gl.bufferSubData` calls), either:
  - Push **one bounding row-band range**: `addUpdateRange(minZ * cols * 3, (maxZ - minZ + 1) * cols * 3)`, **or**
  - Do a **full upload** (`needsUpdate = true` with no ranges)—for `128×128`, the entire `position` buffer is only **195 KB**, and artillery craters happen discretely (1 shell or 6–8 MLRS impacts per turn), not every frame.

### 1.4 Required Post-Deformation Recomputations (`Normals`, `BoundingBox`, `BoundingSphere`)

1. **`geometry.computeBoundingSphere()` & `geometry.computeBoundingBox()` — REQUIRED:**
   - In [`src/objects/Mesh.js`](https://github.com/mrdoob/three.js/blob/dev/src/objects/Mesh.js), `Mesh.prototype.raycast()` first tests the ray against `geometry.boundingSphere` (computing it **only if `null`**) and then against `geometry.boundingBox` (if non-null) before checking any triangles.
   - The renderer also uses `geometry.boundingSphere` for camera frustum culling ([How to update things](https://threejs.org/docs/#manual/en/introduction/How-to-update-things)).
   - **Failure mode if skipped:** A flat initial `PlaneGeometry` has `y ∈ [0, 0]`. Once heightmap hills or deep craters push vertices outside the cached Y bounds, `Raycaster` will falsely reject clicks on raised ridges or deep crater floors, and the terrain mesh can pop out of view when looking at steep angles. Always call both `computeBoundingBox()` and `computeBoundingSphere()` after heightmap generation and crater deformation.
2. **`geometry.computeVertexNormals()` — RECOMMENDED EVEN WITH `flatShading: true`:**
   - Under `flatShading: true`, fragment lighting does **not** use the vertex `normal` attribute (see §2.1).
   - **Subtle Three.js gotcha (shadow mapping):** In [`src/renderers/shaders/ShaderChunk/shadowmap_vertex.glsl.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/shadowmap_vertex.glsl.js), Three.js offsets shadow lookup positions using `shadowWorldNormal * directionalLightShadows[i].normalBias`, where `shadowWorldNormal` is computed from the **vertex `normal` attribute** (`transformedNormal`). If `normal` stays stale at `(0, 1, 0)` on steep hills and crater rims, `light.shadow.normalBias` offsets along `+Y` instead of the actual surface slope, producing shadow acne or peter-panning inside craters.
   - Recomputing `geometry.computeVertexNormals()` across `16,641` vertices (`128×128`) is a single linear pass (~1–2 ms) triggered only on crater impact—or can be scoped to the dirty rect + 1-cell border if you want sub-0.1 ms updates. Note: `computeVertexNormals()` overwrites the whole `normal` array and sets `normal.needsUpdate = true` ([`src/core/BufferGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/core/BufferGeometry.js)).

---

## 2. Low-Poly / Stylized Tabletop Diorama Shading

### 2.1 `flatShading: true` on `MeshStandardMaterial` (Indexed Geometry)

Since Three.js **r163** dropped WebGL 1 support ([Migration Guide](https://github.com/mrdoob/three.js/wiki/Migration-Guide)), `WebGLRenderer` targets **WebGL 2 / GLSL ES 3.00**, where partial-derivative functions `dFdx`, `dFdy`, and `fwidth` are built-in fragment shader primitives requiring no extensions ([Khronos GLSL ES 3.00 Spec](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf)).

In [`src/renderers/shaders/ShaderChunk/normal_fragment_begin.glsl.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/normal_fragment_begin.glsl.js), setting `flatShading: true` on `MeshStandardMaterial` defines `FLAT_SHADED`:

```glsl
#ifdef FLAT_SHADED
    vec3 fdx = dFdx( vViewPosition );
    vec3 fdy = dFdy( vViewPosition );
    vec3 normal = normalize( cross( fdx, fdy ) );
#else
    vec3 normal = normalize( vNormal );
#endif
```

- **Why this wins for Counter-Battery:** Every triangle gets an exact, razor-sharp planar face normal automatically on the GPU **even on an indexed `PlaneGeometry`**—and crater deformation immediately gets crisp new faceted lighting the moment `position` updates!
- *Note:* If toggling `flatShading` at runtime after first render, set `material.needsUpdate = true` to trigger shader recompilation ([`Material` docs](https://threejs.org/docs/#api/en/materials/Material)).

### 2.2 Height-Based & Crater-Scorch Vertex Coloring (`vertexColors: true`)

Setting `vertexColors: true` on `MeshStandardMaterial` multiplies `diffuseColor.rgb` by the geometry's `color` `BufferAttribute` inside [`color_fragment.glsl.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/color_fragment.glsl.js) ([`MeshStandardMaterial` docs](https://threejs.org/docs/#api/en/materials/MeshStandardMaterial)).

- **Critical Color-Space Caveat:** Three.js's working lighting space is **Linear-sRGB**, and **vertex color buffers are NOT auto-converted from sRGB** ([Three.js Manual: Color management](https://threejs.org/docs/#manual/en/introduction/Color-management)). Passing raw sRGB floats into the `color` attribute makes terrain look washed-out. Always convert authored hex/sRGB palette colors through `THREE.Color` (e.g., `tmpColor.setHex(0x6b8e4e)`—which converts sRGB hex to linear-sRGB when `ColorManagement.enabled === true`—or `tmpColor.setRGB(r, g, b, THREE.SRGBColorSpace)`) before writing `tmpColor.r, tmpColor.g, tmpColor.b` into the `Float32Array`.
- **Material base color:** Keep `material.color` at `0xffffff` (default) when driving albedo from `vertexColors: true`, because Three.js multiplies `material.color * vColor`.
- **Crater scorch marks:** On crater impact, write darkened/charred linear-sRGB values into `geometry.attributes.color` for vertices inside the crater radius (using a `scorch` or `deltaHeight` field from `src/sim/`), then set `color.needsUpdate = true` alongside `position`.
- **Trade-off vs. hard per-face colors:** On indexed geometry, `vColor` interpolates smoothly across each flat-shaded triangle. This gives clean biome elevation bands + soft scorch transitions while lighting stays crisply faceted. (Only switch to non-indexed if you specifically require hard, unblended single-color triangles.)

### 2.3 Lightweight Topographic Contour Lines (`onBeforeCompile` + `fwidth`)

For Counter-Battery's "readable height contours" tabletop diorama goal (`DESIGN.md` §5), screen-space anti-aliased iso-elevation lines can be injected into `MeshStandardMaterial` via [`material.onBeforeCompile`](https://threejs.org/docs/#api/en/materials/Material) using WebGL2's built-in `fwidth()` ([Khronos GLSL ES 3.00 Spec](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf)):

- **Injection hooks:**
  1. Vertex shader: add `varying float vWorldY;` at `#include <common>` and assign `vWorldY = worldPosition.y;` after `#include <worldpos_vertex>` ([`worldpos_vertex.glsl.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/worldpos_vertex.glsl.js)).
  2. Fragment shader: add uniforms (`uContourStep`, `uContourWidth`, `uContourColor`, `uContourOpacity`) and `varying float vWorldY;` at `#include <common>`, then blend lines after `#include <color_fragment>` ([`color_fragment.glsl.js`](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/color_fragment.glsl.js)):
     ```glsl
     float coord = vWorldY / uContourStep;
     float fw = max( fwidth( coord ), 1e-5 );
     float dist = abs( fract( coord - 0.5 ) - 0.5 ) / fw;
     float line = 1.0 - smoothstep( 0.0, uContourWidth, dist );
     diffuseColor.rgb = mix( diffuseColor.rgb, uContourColor, line * uContourOpacity );
     ```
- **Required cache key:** Always override `material.customProgramCacheKey = () => 'terrain-contours-v1'` so Three.js does not collide this program with unmodified `MeshStandardMaterial` instances ([`Material.customProgramCacheKey`](https://threejs.org/docs/#api/en/materials/Material)).
- **Why this shines with deformable craters:** Because contours are evaluated per fragment from `worldPosition.y`, newly blasted craters **automatically display concentric topographic contour rings** with constant screen-space line thickness and zero extra geometry or CPU work.
- **Maintenance caveat:** `onBeforeCompile` patches internal shader chunk names; pin the Three.js minor version in `package.json` and keep a visual smoke test when upgrading Three.js. (If you want zero shader patching for an initial prototype, pure `vertexColors` with stepped elevation color stops is a drop-in fallback—though stepping at vertices aliases along triangle edges compared to crisp fragment `fwidth` contours.)

---

## 3. Decoupling from `src/sim/` & Ground Picking

### 3.1 Clean Read-Only Sync Contract (`src/sim/` → `src/render/`)

Keep `src/sim/` 100% pure TypeScript (zero `three` imports):

```ts
// src/sim/terrain.ts (pure TS)
export interface DirtyRect {
  minX: number; maxX: number; // inclusive grid column indices [0..cols-1]
  minZ: number; maxZ: number; // inclusive grid row indices [0..rows-1]
}

export interface HeightmapState {
  readonly cols: number;         // segmentsX + 1
  readonly rows: number;         // segmentsZ + 1
  readonly width: number;        // world X span
  readonly depth: number;        // world Z span
  readonly heights: Float32Array; // row-major: iz * cols + ix
  readonly scorch: Float32Array;  // optional [0..1] crater char mask, same layout
}
```

When a shell or MLRS rocket impacts in `src/sim/`, `applyCrater(state, worldX, worldZ, radius, depth)` mutates `state.heights` (and `state.scorch`) and returns a `DirtyRect`. In `src/render/TerrainView.ts`, `syncTerrain(state, dirtyRect)`:
1. Loops `iz ∈ [minZ..maxZ]`, `ix ∈ [minX..maxX]`, writing `pos.setY(iz * cols + ix, state.heights[idx])` and updating `color` (elevation ramp darkened by `state.scorch[idx]`).
2. Sets `pos.addUpdateRange(...)` (or full upload) + `pos.needsUpdate = true` and `color.needsUpdate = true`.
3. Updates normals (`geometry.computeVertexNormals()` or local dirty-rect + 1-cell border normals) so `shadow.normalBias` stays accurate.
4. Calls `geometry.computeBoundingBox()` and `geometry.computeBoundingSphere()`.

### 3.2 Ground Picking: `Raycaster` vs. `three-mesh-bvh` vs. Pure-TS Grid DDA

- **Built-in `THREE.Raycaster` (`Mesh.prototype.raycast`):** After checking `boundingSphere` and `boundingBox`, Three.js iterates linearly (`O(T)`) over all triangles in the geometry and runs `Ray.intersectTriangle` ([`src/objects/Mesh.js`](https://github.com/mrdoob/three.js/blob/dev/src/objects/Mesh.js), [`Raycaster` docs](https://threejs.org/docs/#api/en/core/Raycaster)).
  - At **`64×64`** (`8,192` triangles) and **`128×128`** (`32,768` triangles), linear raycasting takes roughly **< 1 ms to ~2 ms** in modern V8—completely negligible for click-to-move / click-to-aim and fine for throttled hover cursors.
  - At **`256×256`** (`131,072` triangles), continuous 60 Hz `pointermove` raycasting will start noticeably eating frame budget (~5–10+ ms per mousemove).
- **`three-mesh-bvh`:** [`gkjohnson/three-mesh-bvh`](https://github.com/gkjohnson/three-mesh-bvh) accelerates `Mesh.raycast()` to `O(log T)` via a BVH (`geometry.boundsTree`) and supports in-place deformation via **`geometry.boundsTree.refit()`** without rebuilding the tree when topology/indices stay constant ([`three-mesh-bvh` README](https://github.com/gkjohnson/three-mesh-bvh)).
  - **Verdict for v1:** **Overkill for `64×64`–`128×128`**. It adds a third-party dependency, initial BVH build time, extra memory, and `refit()` bookkeeping after craters.
- **Alternative if hover picking ever needs acceleration:** Because the terrain is a **uniform 2D heightfield**, a 40-line **2D grid DDA / ray-marcher** against `HeightmapState` in `src/sim/` tests only `O(N)` cells (~128 cells max instead of 32,768 triangles), needs **zero** acceleration structure rebuild/refit after craters, and can be unit-tested in Vitest. For v1, start with vanilla `THREE.Raycaster` (it's 5 lines of code) and only swap if profiling shows hover latency.

---

## 4. Performance & Resolution Budget (WebGL2)

All figures below assume an indexed `PlaneGeometry(W, D, N, N)` with `Float32` `position` (3), `normal` (3), `color` (3), and `uv` (2) attributes (`44 bytes/vertex` total across vertex attributes) plus index buffer (`2 B/index` for `Uint16`, `4 B/index` for `Uint32` when vertex count `> 65,535`, selected automatically by `BufferGeometry.setIndex` — [`src/core/BufferGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/core/BufferGeometry.js)):

| Grid (`N×N` segs) | Indexed Vertices `(N+1)²` | Triangles `2N²` | Index Type & Size | Position Buffer (`Float32`) | Total GPU Buffers (pos+norm+col+uv+idx) | Non-Indexed Vertices (`6N²`) | Crater Sync & Raycast Profile |
| :--- | ---: | ---: | :--- | ---: | ---: | ---: | :--- |
| **`64 × 64`** | 4,225 | 8,192 | `Uint16` (~48 KB) | ~49.5 KB | ~230 KB | 24,576 | Ultra-fast (< 0.5 ms full update & raycast); chunky low-poly facets (~1.5–2 m cells on a 100 m map) |
| **`128 × 128`** *(Recommended v1)* | 16,641 | 32,768 | `Uint16` (~192 KB) | ~195 KB | ~907 KB | 98,304 | Sweet spot: crisp crater bowls + low-poly diorama look; ~1–2 ms full normal+bounds recompute; trivial WebGL2 upload |
| **`256 × 256`** | 66,049 *(> 65,535)* | 131,072 | **`Uint32`** (~1.50 MB) | ~774 KB | ~4.3 MB | 393,216 | Crosses 16-bit index limit; full `computeVertexNormals` & hover `Raycaster` become noticeably heavier; needs dirty-rect normals + BVH/grid-DDA raycast for smooth 60 fps hover |

### Key Budget Takeaways for Counter-Battery

- **Turn-based update cadence works in our favor:** Unlike continuous cloth/water sims that deform every frame at 60 Hz, Counter-Battery deforms terrain only on ballistic impact (1 howitzer shell or a 6–8 rocket MLRS ripple spread across ~1–2 seconds). Even an MLRS salvo hitting every 150 ms updates a `128×128` mesh well under 2 ms on CPU and microseconds on WebGL2 `bufferSubData`.
- **Avoid crossing `255 × 255` segments (`65,536` vertices):** Staying at `128 × 128` keeps indices in `Uint16` (half the index bandwidth), keeps the entire terrain under `1 MB` of VRAM, keeps craters clearly sculpted (a 10 m crater spans ~12×12 grid cells on a 100 m battlefield), and keeps stylized low-poly facets visibly crisp rather than looking overly smooth.
- **Optional memory trim:** If you never texture-map the terrain (pure `vertexColors` + procedural shader contours), you can even omit or ignore `uv` updates, and `color` could use normalized `Uint8BufferAttribute` (quartering color buffer size from 195 KB to 49 KB) if desired—though `Float32BufferAttribute` avoids 8-bit quantization banding in linear-sRGB dark shades (like crater scorch shadows).

---

## Primary Sources

1. Three.js `PlaneGeometry` source — https://github.com/mrdoob/three.js/blob/dev/src/geometries/PlaneGeometry.js
2. Three.js `PlaneGeometry` docs — https://threejs.org/docs/#api/en/geometries/PlaneGeometry
3. Three.js `BufferGeometry` source — https://github.com/mrdoob/three.js/blob/dev/src/core/BufferGeometry.js
4. Three.js `BufferGeometry` docs — https://threejs.org/docs/#api/en/core/BufferGeometry
5. Three.js `BufferAttribute` source — https://github.com/mrdoob/three.js/blob/dev/src/core/BufferAttribute.js
6. Three.js `BufferAttribute` docs — https://threejs.org/docs/#api/en/core/BufferAttribute
7. Three.js `BufferAttributeUsage` constants docs — https://threejs.org/docs/#api/en/constants/BufferAttributeUsage
8. Three.js `WebGLAttributes` source (`updateRanges` & `bufferSubData`) — https://github.com/mrdoob/three.js/blob/dev/src/renderers/webgl/WebGLAttributes.js
9. Three.js `Mesh` source (`raycast` bounding volume checks) — https://github.com/mrdoob/three.js/blob/dev/src/objects/Mesh.js
10. Three.js `Raycaster` docs — https://threejs.org/docs/#api/en/core/Raycaster
11. Three.js Manual: How to update things — https://threejs.org/docs/#manual/en/introduction/How-to-update-things
12. Three.js Manual: Color management — https://threejs.org/docs/#manual/en/introduction/Color-management
13. Three.js `MeshStandardMaterial` docs — https://threejs.org/docs/#api/en/materials/MeshStandardMaterial
14. Three.js `Material` docs (`flatShading`, `vertexColors`, `onBeforeCompile`, `customProgramCacheKey`) — https://threejs.org/docs/#api/en/materials/Material
15. Three.js `normal_fragment_begin.glsl.js` (`FLAT_SHADED` `dFdx`/`dFdy`) — https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/normal_fragment_begin.glsl.js
16. Three.js `shadowmap_vertex.glsl.js` (`normalBias` via vertex normal) — https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/shadowmap_vertex.glsl.js
17. Three.js `worldpos_vertex.glsl.js` — https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/worldpos_vertex.glsl.js
18. Three.js `color_fragment.glsl.js` — https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/color_fragment.glsl.js
19. Three.js Migration Guide (`r159` `updateRanges`, `r163` WebGL 1 removal) — https://github.com/mrdoob/three.js/wiki/Migration-Guide
20. Three.js official terrain raycast example — https://github.com/mrdoob/three.js/blob/dev/examples/webgl_geometry_terrain_raycast.html
21. MDN `WebGL2RenderingContext.bufferSubData()` — https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/bufferSubData
22. MDN `WebGLRenderingContext.bufferData()` (`DYNAMIC_DRAW`) — https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/bufferData
23. Khronos OpenGL ES Shading Language 3.00 Spec (`dFdx`, `dFdy`, `fwidth`) — https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf
24. `three-mesh-bvh` repository (`MeshBVH.refit()`) — https://github.com/gkjohnson/three-mesh-bvh
