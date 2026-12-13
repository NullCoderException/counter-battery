# Research: Deterministic 3D Ballistics, Wind, and Heightmap Collision in TypeScript

> **Context:** Counter-Battery (Vite + TypeScript + vanilla Three.js + Vitest; pure-TS `src/sim/` with zero Three.js imports).
> **Scope:** Primary-source evaluation of (1) ballistic trajectory integration & determinism, (2) heightmap sampling & continuous collision detection matching Three.js `PlaneGeometry`, and (3) zero-dependency deterministic 32-bit PRNGs in TypeScript.

---

## Recommended Pattern for Counter-Battery v1

For v1 (constant gravity + constant per-turn wind vector, 155mm Howitzer single shells, ripple-fired 6–8 rocket MLRS salvos with per-impact crater deformation, ghost arc preview, and deterministic Vitest replay):

1. **Ballistics — Closed-Form Analytical Kinematics inside a Fixed-Timestep Event Loop:**
   - Represent every projectile by immutable launch parameters `(p0, v0, a, launchTime)` where `a = (windX, -g, windZ)` and evaluate position/velocity analytically via `p(τ) = p0 + v0*τ + 0.5*a*τ²` (`τ = t - launchTime`).
   - Run live turn resolution on a fixed simulation tick `dt = 1/60 s` (per Glenn Fiedler, [*Fix Your Timestep!*](https://gafferongames.com/post/fix_your_timestep/)), evaluating `p(τ_k)` analytically at each tick and testing continuous collision on the chord `[p(τ_k), p(τ_{k+1})]`.
   - **Why:** Guarantees **zero truncation drift** and **100% parity** between ghost trajectory preview, AI aiming solver, and live flight, while still resolving sequential MLRS impacts chronologically so crater #1 deforms the heightmap before rocket #4 lands. If Phase 3 adds quadratic drag or gusting wind, swap only the step evaluator inside that same fixed-dt loop to Velocity Verlet or RK4 while preserving preview/flight parity.
   - **Cross-engine determinism guard:** Compute `v0` from `(azimuth, elevation, speed)` once at fire time; remember `Math.sin`/`Math.cos` are `implementation-approximated` in [ECMA-262](https://tc39.es/ecma262/#sec-math.sin), whereas all subsequent `+`, `-`, `*`, `/`, and `Math.sqrt` operations are bit-exact IEEE-754 binary64 across all JS engines ([ECMA-262 §6.1.6.1](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type)).

2. **Terrain Heightmap & Continuous Collision — `Float32Array` + Exact `PlaneGeometry` Barycentric Sampling + 2D DDA + Exact Triangle Solve:**
   - Store heightmap elevations in `src/sim/` as a **`Float32Array`** (`gridX1 * gridY1`) so simulation heights match Three.js `BufferAttribute(Float32Array, 3)` vertex `y` coordinates bit-for-bit with zero float64→float32 quantization drift ([MDN `Float32Array`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Float32Array), [Three.js `BufferGeometry`](https://threejs.org/docs/#api/en/core/BufferGeometry)).
   - Orient the visual terrain mesh via `new THREE.PlaneGeometry(W, D, gridX, gridY)` followed by `geometry.rotateX(-Math.PI / 2)` (so `ix` maps to `+X`, `iy` maps to `+Z`, and normals point `+Y`).
   - Sample height in `src/sim/` using **exact barycentric interpolation on the `u + v = 1` diagonal split** (`(a, b, d)` for `u + v <= 1`; `(b, c, d)` for `u + v >= 1`), matching [`PlaneGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/geometries/PlaneGeometry.js) exactly. Never use bilinear interpolation — it diverges by up to `25%` of diagonal saddle height (`5 m` on a `10 m` diagonal ridge).
   - Detect impacts by traversing each fixed-dt chord `[p(t_k), p(t_{k+1})]` across grid cells with **2D DDA** ([Amanatides & Woo, 1987](https://diglib.eg.org/handle/10.2312/egtp.19871000)) and solving exact intersection against each crossed cell's two triangles (or bisecting `y(t) - H(x(t), z(t)) = 0` on the crossing bracket). This eliminates shell tunneling through thin ridges.

3. **Deterministic Seeded PRNG — `sfc32` Seeded by `SplitMix32`:**
   - Use **`sfc32`** (128-bit state, guaranteed min period $2^{32}$, average period $\approx 2^{127}$, passes PractRand & BigCrush with zero linear-complexity artifacts) initialized from a single 32-bit user/match seed via 4 steps of **`SplitMix32`** (bijective Weyl + `hash-prospector` mixer) plus a 12–15 round warm-up ([PractRand `RNG_engines.txt`](http://pracrand.sourceforge.net/RNG_engines.txt), [bryc `PRNGs.md`](https://github.com/bryc/code/blob/master/jshash/PRNGs.md)).
   - Serialize state cleanly as a plain JSON-safe 4-tuple `[a, b, c, counter]` of `uint32` values (`>>> 0`) for Vitest snapshots, deterministic replays, and independent sub-streams (terrain generation, wind roll, MLRS spread, AI).
   - Avoid `Mulberry32` for general-purpose simulation streams (non-bijective mixer skips ~1/3 of 32-bit outputs; $2^{32}$ period ceiling).

---

## 1. Trajectory Integration & Floating-Point Determinism

### 1.1 Equations of Motion in Counter-Battery

For Counter-Battery v1, a projectile experiences constant gravitational acceleration $\mathbf{g} = (0, -g, 0)$ and a per-turn constant horizontal wind acceleration $\mathbf{a}_w = (w_x, 0, w_z)$, giving total constant acceleration $\mathbf{a} = (w_x, -g, w_z)$:

$$\mathbf{p}(\tau) = \mathbf{p}_0 + \mathbf{v}_0 \tau + \frac{1}{2}\mathbf{a}\tau^2, \qquad \mathbf{v}(\tau) = \mathbf{v}_0 + \mathbf{a}\tau$$

where $\tau = t - t_{\text{launch}} \ge 0$ is elapsed flight time since launch.

### 1.2 Analytical Parabola vs. Fixed-Timestep Numerical Integrators

Glenn Fiedler's [*Integration Basics*](https://gafferongames.com/post/integration_basics/) and [*Fix Your Timestep!*](https://gafferongames.com/post/fix_your_timestep/) establish the canonical trade-offs between game physics integrators and fixed-timestep loops:

| Method | Update Rule (for constant $\mathbf{a}$) | Accuracy Order | Error Under Constant $\mathbf{a}$ | Preview vs. Flight Parity | Supports Non-Linear Drag / Gusting Wind? | Cost per Tick |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Closed-Form Analytical** | $\mathbf{p}(\tau) = \mathbf{p}_0 + \mathbf{v}_0 \tau + \frac{1}{2}\mathbf{a}\tau^2$ | Exact | **0 truncation error** ($O(1)$ FP rounding) | **Exact** (same function evaluates preview, AI solver, & flight) | Constant $\mathbf{a}$ only (linear drag has closed form via `Math.exp`, but `Math.exp` is engine-approximated) | 1 multiply-add per axis |
| **Explicit (Forward) Euler** | $\mathbf{p}_{n+1} = \mathbf{p}_n + \mathbf{v}_n \Delta t$<br>$\mathbf{v}_{n+1} = \mathbf{v}_n + \mathbf{a}\Delta t$ | 1st order ($O(\Delta t)$) | Overshoots by $+\frac{1}{2}\mathbf{a}\Delta t^2$ per step; unstable for stiff forces ([Fiedler](https://gafferongames.com/post/integration_basics/)) | Matches only if preview runs identical Euler loop | Yes (poor stability) | Minimal |
| **Semi-Implicit (Symplectic) Euler** | $\mathbf{v}_{n+1} = \mathbf{v}_n + \mathbf{a}\Delta t$<br>$\mathbf{p}_{n+1} = \mathbf{p}_n + \mathbf{v}_{n+1}\Delta t$ | 1st order ($O(\Delta t)$) | **Undershoots** by $-\frac{1}{2}\mathbf{a}\Delta t^2$ per step (accumulates $-\frac{1}{2}\mathbf{a}T\Delta t$ over flight $T$) | **Mismatches** analytical preview unless preview also steps Euler | Yes (symplectic, stable) | Minimal |
| **Velocity Verlet** | $\mathbf{p}_{n+1} = \mathbf{p}_n + \mathbf{v}_n \Delta t + \frac{1}{2}\mathbf{a}_n \Delta t^2$<br>$\mathbf{v}_{n+1} = \mathbf{v}_n + \frac{1}{2}(\mathbf{a}_n + \mathbf{a}_{n+1})\Delta t$ | 2nd order ($O(\Delta t^2)$) | **0 truncation error** (exact for constant $\mathbf{a}$; minor $O(N)$ FP accumulation over $N$ steps) | Matches analytical within FP ulps | Yes (excellent for position-dependent forces; needs iteration/prediction for velocity-dependent drag) | Low |
| **RK4 (Classical Runge-Kutta)** | Weighted average of 4 slope evaluations ($k_1, k_2, k_3, k_4$) ([Fiedler](https://gafferongames.com/post/integration_basics/)) | 4th order ($O(\Delta t^4)$) | **0 truncation error** (exact for polynomials up to degree 4) | Matches analytical within FP ulps | **Best** for quadratic aerodynamic drag $\mathbf{F}_d = -c_d \|\mathbf{v}_{\text{rel}}\| \mathbf{v}_{\text{rel}}$ and altitude/time-varying wind | $4\times$ derivative evals |

#### Concrete Impact of Semi-Implicit Euler Drift on Artillery Gameplay
Substituting $\mathbf{v}_{n+1} = \mathbf{v}_n + \mathbf{a}\Delta t$ into $\mathbf{p}_{n+1} = \mathbf{p}_n + \mathbf{v}_{n+1}\Delta t$ yields $\mathbf{p}_{n+1} = \mathbf{p}_n + \mathbf{v}_n \Delta t + \mathbf{a}\Delta t^2$ — missing the $\frac{1}{2}$ factor on $\mathbf{a}\Delta t^2$. Over $N = T / \Delta t$ steps under gravity $g = 9.81\,\text{m/s}^2$, the cumulative vertical error is:

$$\Delta y_{\text{error}} = -\frac{1}{2} g T \Delta t$$

For a typical $T = 10\,\text{s}$ artillery flight at $\Delta t = 1/60\,\text{s}$, semi-implicit Euler falls **$0.82\,\text{m}$ short vertically** (and on a $45^\circ$ descent, shifts horizontal impact point by nearly a meter). If a ghost preview arc draws the closed-form parabola while live flight integrates with semi-implicit Euler, **shells will consistently land short of the preview reticle**. Using closed-form analytical evaluation (or Velocity Verlet / RK4) eliminates this bug completely.

### 1.3 Single 155mm Howitzer vs. Ripple-Fired MLRS Salvos

Both weapons share the exact same trajectory kernel:
- **155mm Howitzer:** 1 projectile with `launchTime = 0`, deterministic `(p0, v0, a)`.
- **MLRS Salvo (6–8 rockets):** $N$ projectiles spawned at turn fire time with:
  - Deterministic ripple launch offset: `launchTime_i = i * rippleInterval` (e.g., `0.12 s`).
  - Deterministic per-rocket spread sampled from the turn PRNG in strict index order `i = 0 .. N-1` (azimuth jitter, elevation jitter, and/or speed jitter).
- **Critical MLRS Interaction Caveat (Crater Deformation Mid-Salvo):**
  Per Counter-Battery's design (`DESIGN.md`), each rocket impact deforms the terrain heightmap. If all 8 MLRS impacts were solved independently at $t = 0$ against the pre-salvo terrain, later rockets could detonate mid-air over craters already carved by earlier rockets.
  **Solution:** Step the active salvo chronologically on a fixed tick $t_k = k \cdot \Delta t$ (e.g., $\Delta t = 1/60\,\text{s}$). At each tick, for every airborne rocket with $t_k \ge t_{\text{launch}, i}$, compute exact analytical endpoints $\mathbf{p}(\tau_k)$ and $\mathbf{p}(\tau_{k+1})$ and test continuous collision against the *current* heightmap. If multiple rockets hit within the same tick, sort collisions by exact fractional impact time $t_{\text{impact}} \in [t_k, t_{k+1}]$ (tie-breaking by rocket index `i`), apply crater deformation + splash damage in exact chronological order, and re-check remaining rockets in that tick if their cell was deformed.
- **Render Interpolation:** Per Fiedler's [*Fix Your Timestep!*](https://gafferongames.com/post/fix_your_timestep/), the Three.js render loop accumulates variable `requestAnimationFrame` delta time, advances `src/sim/` in fixed `dt` steps, and renders each projectile smoothly at `lerp(prevPos, currPos, alpha)` (or directly evaluates `p(renderTime - launchTime)` between impacts for exact smooth curves at 60/120/144 Hz).

### 1.4 Floating-Point Determinism Across JS Engines (ECMA-262)

According to the ECMAScript Language Specification (**ECMA-262**):
1. **Bit-Exact Operations:** ECMAScript `Number` values are IEEE 754-2019 binary64 double-precision floats ([ECMA-262 §6.1.6.1](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type)). Arithmetic operations (`Number::add`, `Number::subtract`, `Number::multiply`, `Number::divide`) and `Math.sqrt` are strictly specified using IEEE 754 **`roundTiesToEven`** rounding ([ECMA-262 §21.3.2.32 `Math.sqrt`](https://tc39.es/ecma262/#sec-math.sqrt)). Evaluating `p0 + v0 * t + 0.5 * a * t * t` with fixed operation order produces **bit-identical** results across V8 (Chrome/Node/Vitest), SpiderMonkey (Firefox), and JavaScriptCore (Safari).
2. **`implementation-approximated` Transcendentals:** ECMA-262 explicitly classifies `Math.sin`, `Math.cos`, `Math.tan`, `Math.atan2`, `Math.exp`, and `Math.pow` as **`implementation-approximated`** ([ECMA-262 §4.3 / §21.3.2.31 `Math.sin`](https://tc39.es/ecma262/#sec-math.sin)), only recommending (non-normatively) algorithms such as Sun's `fdlibm`. Different JS engines (or even engine versions) can legally differ by 1–2 ULPs on `Math.sin(azimuth)` or `Math.cos(elevation)`.
   - **Practical impact for Counter-Battery:**
     - **Same-engine parity (preview vs. flight vs. Vitest on Node/V8):** 100% bit-exact as long as both preview and flight call the same `computeLaunchVelocity(azimuth, elevation, speed)` helper in `src/sim/`.
     - **Cross-engine replay safety:** Store/pass the computed launch vector `v0` in replay logs (or quantize inputs/outputs to e.g. `Math.fround` or $10^{-6}$ precision) so replays never depend on cross-browser transcendental rounding. Avoid closed-form linear drag via `Math.exp` if strict cross-engine determinism is required; fixed-dt Velocity Verlet / RK4 uses only `+`, `-`, `*`, `/`!
3. **Float32 Boundary (`Float32Array` & `Math.fround`):** Three.js uploads vertex positions to WebGL via `Float32Array` (IEEE 754 binary32, 24-bit significand, ~7 decimal digits). Storing heightmap values in a `Float32Array` in `src/sim/` (and using [`Math.fround`](https://tc39.es/ecma262/#sec-math.fround) if ever verifying single-precision parity) guarantees that `src/sim/` and `src/render/` operate on the **exact same vertex heights**.

---

## 2. Heightmap Sampling & Continuous Collision Detection

### 2.1 Exact Three.js `PlaneGeometry` Vertex Layout & Triangulation

From the authoritative Three.js source ([`mrdoob/three.js` — `src/geometries/PlaneGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/geometries/PlaneGeometry.js), see also [Three.js `PlaneGeometry` Docs](https://threejs.org/docs/#api/en/geometries/PlaneGeometry)):

```js
// From mrdoob/three.js src/geometries/PlaneGeometry.js
const width_half = width / 2;
const height_half = height / 2;
const gridX = Math.floor( widthSegments );
const gridY = Math.floor( heightSegments );
const gridX1 = gridX + 1;
const gridY1 = gridY + 1;
const segment_width = width / gridX;
const segment_height = height / gridY;

for ( let iy = 0; iy < gridY1; iy ++ ) {
    const y = iy * segment_height - height_half;
    for ( let ix = 0; ix < gridX1; ix ++ ) {
        const x = ix * segment_width - width_half;
        vertices.push( x, - y, 0 ); // NOTE: negated y!
        normals.push( 0, 0, 1 );
        uvs.push( ix / gridX );
        uvs.push( 1 - ( iy / gridY ) );
    }
}

for ( let iy = 0; iy < gridY; iy ++ ) {
    for ( let ix = 0; ix < gridX; ix ++ ) {
        const a = ix + gridX1 * iy;
        const b = ix + gridX1 * ( iy + 1 );
        const c = ( ix + 1 ) + gridX1 * ( iy + 1 );
        const d = ( ix + 1 ) + gridX1 * iy;

        indices.push( a, b, d ); // Triangle 1
        indices.push( b, c, d ); // Triangle 2
    }
}
```

#### Coordinate Mapping After `geometry.rotateX(-Math.PI / 2)`
In Three.js (right-handed, Y-up), rotating a point $(x_{\text{local}}, y_{\text{local}}, z_{\text{local}})$ by $\theta = -\pi/2$ around the X-axis maps:

$$(x', y', z') = (x_{\text{local}},\; z_{\text{local}},\; -y_{\text{local}})$$

Because `PlaneGeometry.js` pushes `(x, -y, 0)` where `y = iy * segment_height - height_half`, the double negation cancels cleanly after `geometry.rotateX(-Math.PI / 2)`:
- **$x' = ix \cdot \Delta x - W/2$** (increases monotonically with `ix` along $+X$)
- **$y' = 0 \to H[\text{iy} \cdot \text{gridX1} + \text{ix}]$** (elevation along $+Y$; front-face normal $(0, 0, 1)$ rotates to $(0, 1, 0)$)
- **$z' = iy \cdot \Delta z - D/2$** (increases monotonically with `iy` along $+Z$)

For any world point $(x, z)$ inside cell `(ix, iy)` with local normalized cell coordinates:
$$u = \frac{x - x_{ix}}{\Delta x} \in [0, 1], \qquad v = \frac{z - z_{iy}}{\Delta z} \in [0, 1]$$

The four cell vertices and two rendered triangles are:

```text
  a (0,0) h00 ─────────── d (1,0) h10     +X (u) ──►
       │                ╱ │
       │   Tri 1       ╱  │
       │  (a,b,d)     ╱   │
       │  u + v ≤ 1  ╱    │
       │            ╱     │
       │           ╱ Tri 2│
       │          ╱ (b,c,d)
       │         ╱ u+v ≥ 1│
       │        ╱         │
  b (0,1) h01 ─────────── c (1,1) h11
       │
       ▼ +Z (v)
```

- **Shared diagonal:** Connects **`b` `(0, 1)`** to **`d` `(1, 0)`**, along the line **$u + v = 1$**.
- **Triangle 1 `(a, b, d)`** covers **$u + v \le 1$**.
- **Triangle 2 `(b, c, d)`** covers **$u + v \ge 1$**.

> **Warning (Rotation Sign Trap):** Using `rotateX(+Math.PI / 2)` flips the plane upside-down (normal `-Y`), reverses `iy` to `-Z`, and mirrors the diagonal relative to `u + v = 1`. Always apply **`geometry.rotateX(-Math.PI / 2)`** (or construct a custom `BufferGeometry` in XZ using the identical `(a, b, d)` / `(b, c, d)` index pattern) and mutate vertex `Y` (`posAttr.setY(idx, heights[idx])`) + `computeVertexNormals()` on crater deformation.

### 2.2 Bilinear Interpolation vs. Exact Barycentric Interpolation

| Method | Formula in Cell `(ix, iy)` with $u, v \in [0, 1]$ | Matches Visual Three.js `PlaneGeometry`? | Max Error vs. Rendered Mesh |
| :--- | :--- | :--- | :--- |
| **Bilinear Interpolation** | $(1-u)(1-v)h_{00} + u(1-v)h_{10} + (1-u)v h_{01} + uv h_{11}$ | **No** (produces a hyperbolic paraboloid saddle, not two planar triangles) | At cell center $(0.5, 0.5)$: $\Delta h = \frac{1}{4}\|(h_{01} + h_{10}) - (h_{00} + h_{11})\|$ |
| **Exact Barycentric (`PlaneGeometry` Split)** | If $u + v \le 1$: $h_{00} + u(h_{10} - h_{00}) + v(h_{01} - h_{00})$<br>Else ($u + v > 1$): $h_{11} + (1 - u)(h_{01} - h_{11}) + (1 - v)(h_{10} - h_{11})$ | **Exact** (bit-matched to GPU rasterized triangle plane, assuming `Float32Array` heights) | **0** (up to single-precision GPU interpolation rounding) |

**Why Bilinear Fails Visually in Counter-Battery:**
Counter-Battery uses a stylized low-poly battlefield (`DESIGN.md`) with sharp ridges and steep crater rims. Consider a single grid cell straddling a diagonal ridge where `h01 = h10 = 10 m` and `h00 = h11 = 0 m`:
- Rendered `PlaneGeometry` mesh height at cell center $(0.5, 0.5)$: **`10.0 m`** (lies directly on the `b–d` ridge edge).
- Bilinear interpolation at $(0.5, 0.5)$: **`5.0 m`**.
A shell grazing at `y = 7.5 m` would visually **pass straight through `2.5 m` of solid mountain** before detonating behind the ridge! Exact barycentric sampling costs *fewer* multiplications than bilinear (2 multiplies vs. 4–6) and guarantees exact visual/simulation agreement.

### 2.3 Continuous Collision Detection: Discrete Sampling vs. DDA + Exact Refinement

| Strategy | How It Works | Can Tunnel Thin Ridges? | Impact Precision | Complexity |
| :--- | :--- | :--- | :--- | :--- |
| **Naive Discrete Point Sampling** | Check `p(t_k).y <= sampleHeight(p(t_k).x, p(t_k).z)` at fixed `dt` | **Yes!** A fast shell (`v = 120 m/s`, `dt = 1/60 s` → `2 m/step`; or `dt = 1/20 s` → `6 m/step`) can step cleanly over a `1–2 m` ridge crest without ever having an endpoint below terrain. | Coarse ($O(v \cdot \Delta t)$); explodes underground. | Trivial |
| **Fixed-dt Chord + 2D Grid DDA + Exact Triangle Solve** | Project chord `[p(t_k), p(t_{k+1})]` onto XZ; visit **every** grid cell crossed via 2D DDA ([Amanatides & Woo, 1987](https://diglib.eg.org/handle/10.2312/egtp.19871000)); in each cell, intersect segment against the cell's two triangles (`a,b,d` and `b,c,d`) — or run bisection on $f(t) = y(t) - H(x(t), z(t))$. | **No** (visits 100% of horizontally crossed cells; vertical parabolic sag over `dt = 1/60 s` is only $\frac{1}{8}g\Delta t^2 \approx 0.34\,\text{mm}$). | **Exact** (analytic linear/quadratic root or `< 1e-6 m` via 16-step bisection). | Moderate (~80 LOC pure TS) |
| **Full Trajectory 2D DDA + Per-Triangle Quadratic Solve** | Step 2D DDA directly along the analytical XZ curve (note: with constant crosswind, XZ projection is a 2D parabola, not a straight line!) and solve exact 1D quadratic $y(t) - (Ax(t) + Bz(t) + C) = 0$ per triangle. | **No** (exact even for grazing arcs that dip below a triangle mid-cell and exit above). | Machine precision ($< 10^{-12}\,\text{m}$). | Higher (curved 2D DDA or bounding chord subdivision needed when wind $\ne 0$) |

#### Why Fixed-dt Chord (`dt = 1/60 s`) + 2D DDA + Per-Triangle Solve Is the Sweet Spot
1. **Handles Crosswind Trivially:** Under constant crosswind $\mathbf{a}_w = (w_x, 0, w_z)$, the XZ trajectory is curved, so a single straight-line DDA from launch to target is invalid. Over a short fixed tick `dt = 1/60 s`, the chord `[p(t_k), p(t_{k+1})]` is straight to within $\frac{1}{8}\|\mathbf{a}\|\Delta t^2$ ($\approx 0.34\,\text{mm}$ vertically under $g = 9.81\,\text{m/s}^2$, and $< 0.2\,\text{mm}$ laterally under strong wind), so standard straight-line **2D Amanatides & Woo DDA** ([Eurographics 1987](https://diglib.eg.org/handle/10.2312/egtp.19871000)) visits every cell cleanly.
2. **Fast Early-Out per Cell:** Each visited cell `(ix, iy)` has a cheap max-height bound `cellMaxY = Math.max(h00, h10, h01, h11)`. If `Math.min(p0.y, p1.y) > cellMaxY`, skip triangle intersection immediately (rejects >95% of airborne cells in 4 comparisons).
3. **Exact Triangle Intersection Inside Candidate Cells:**
   - Inside a candidate cell, split the chord's `[sEnter, sExit]` interval at the `u + v = 1` diagonal crossing parameter (if it crosses the diagonal within `[sEnter, sExit]`), yielding at most two sub-intervals—each lying strictly inside a single flat triangle plane!
   - On a single flat triangle plane, $d(s) = y_{\text{chord}}(s) - h_{\text{tri}}(u(s), v(s))$ is **linear in $s$**! If $d(s_0) \ge 0$ and $d(s_1) \le 0$, the exact chord hit parameter is simply $s^* = s_0 + (s_1 - s_0) \cdot \frac{d(s_0)}{d(s_0) - d(s_1)}$ — **no iterative loop required** (or optionally 10–12 iterations of bisection on the true parabola $y(t) - H(x(t), z(t))$ on $[t_k + s_0 \Delta t,\; t_k + s_1 \Delta t]$ to eliminate even the $0.34\,\text{mm}$ chord sag).
   - **Bonus:** Checking the exact `u + v = 1` diagonal crossing point *also* catches grazing collisions where both cell-entry and cell-exit points are slightly above the ground, while the diagonal ridge crest between `b` and `d` pokes up through the chord!

---

## 3. Deterministic Seeded PRNG in TypeScript

### 3.1 JavaScript 32-Bit Integer Semantics (Primary Spec Rules)

JavaScript `Number` is an IEEE-754 binary64 float with 53 bits of exact integer precision (`Number.MAX_SAFE_INTEGER = 2^53 - 1`), so naive `a * b` on two 32-bit integers produces a 64-bit product that **loses its low 11 bits** due to floating-point rounding! Deterministic 32-bit PRNGs in TypeScript MUST obey four strict ECMA-262 rules:

1. **`Math.imul(a, b)`** ([ECMA-262 §21.3.2.20](https://tc39.es/ecma262/#sec-math.imul), [MDN `Math.imul`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/imul)): Performs exact C-style 32-bit wrapping integer multiplication, returning the exact low 32 bits as a signed `int32`. Not `implementation-approximated` — bit-exact everywhere.
2. **`x | 0`**: Coerces to signed 32-bit integer (`ToInt32`) with exact wrap-around on additions (`(a + b) | 0`).
3. **`x >>> 0` and `x >>> k`** ([MDN `>>>`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Unsigned_right_shift)): Logical (zero-fill) unsigned right shift (`ToUint32`). **Never use `>>`** when porting C `uint32_t` right-shifts or rotations (`(x << k) | (x >>> (32 - k))`), because `>>` sign-extends negative signed 32-bit integers!
4. **Uniform Float Conversion `[0, 1)`**: Return `(u32 >>> 0) / 4294967296` (i.e. divide by $2^{32} = \text{0x100000000}$). Dividing by `4294967296` (an exact power of 2) adjusts only the IEEE-754 exponent with zero rounding bias and strictly produces values in $[0, 1)$ (never `1.0`).

### 3.2 Candidate PRNG Comparison

| PRNG | Author / Primary Source | State Size | Period | Statistical Quality (PractRand / BigCrush) | Serialization & Replay | Key Caveats |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Mulberry32** | Tommy Ettinger ([GitHub Gist](https://gist.github.com/tommyettinger/e6d3e8816da79b45bfe582384c2fe14a)) | 32 bits (`1 × uint32`) | $2^{32}$ (~4.29B outputs = 16 GB) | Passes gjrand / PractRand up to period exhaustion (~16–32 GB) | Trivial (`1 uint32`) | **Non-bijective output mixer** (`Math.imul(t ^ (t >>> 15), t | 1)`): skips ~1/3 of all 32-bit integers and produces duplicates within a single cycle ([bryc `PRNGs.md`](https://github.com/bryc/code/blob/master/jshash/PRNGs.md)). Short $2^{32}$ period. |
| **SplitMix32** | Adapted from SplitMix64 (Vigna) + 32-bit `hash-prospector` mixer ([skeeto/hash-prospector #19](https://github.com/skeeto/hash-prospector/issues/19)) | 32 bits (`1 × uint32`) | $2^{32}$ (~4.29B outputs) | **Bijective** (hits every `uint32` once per cycle); near-zero avalanche bias (~0.107); passes PractRand up to period limit | Trivial (`1 uint32`) | Strictly better than Mulberry32 for 32-bit state; **ideal as a seed expander** (e.g., turning 1 integer seed into 4 state words for `sfc32`/`xoshiro128**`), but still capped at $2^{32}$ period for multi-stream sims. |
| **`sfc32`** *(Small Fast Counting 32)* | Chris Doty-Humphrey ([PractRand `RNG_engines.txt`](http://pracrand.sourceforge.net/RNG_engines.txt)) | 128 bits (`4 × uint32`: `a, b, c, counter`) | Min **$2^{32}$**, avg **$\approx 2^{127}$** | **Top-tier**: passes PractRand past multi-TB thresholds & TestU01 BigCrush; **no low-bit linear artifacts** ([PractRand](http://pracrand.sourceforge.net/RNG_engines.txt), [bryc `PRNGs.md`](https://github.com/bryc/code/blob/master/jshash/PRNGs.md)) | Clean 4-tuple `[a, b, c, counter]` (all `uint32`) | **Requires 12–15 warm-up rounds** (or SplitMix32 seeding) when seeded from small/sparse integers so initial outputs are fully diffused; no closed-form `jump()` function (use distinct seeded instances instead). |
| **`xoshiro128**`** *(and `xoshiro128++`)* | David Blackman & Sebastiano Vigna ([`prng.di.unimi.it`](https://prng.di.unimi.it/), [`xoshiro128starstar.c`](https://prng.di.unimi.it/xoshiro128starstar.c)) | 128 bits (`4 × uint32`: `s0..s3`) | Exact **$2^{128} - 1$** | Passes BigCrush & PractRand on full words; 4-D equidistributed (`**`) / 3-D (`++`) ([Vigna](https://prng.di.unimi.it/)) | Clean 4-tuple `[s0, s1, s2, s3]`; has official `jump()` ($2^{64}$ steps) | **All-zero state `[0,0,0,0]` is forbidden** (locks at 0 forever); lowest bits have lower linear complexity (fail isolated binary-matrix-rank tests, per [Vigna](https://prng.di.unimi.it/)); JS port MUST use `Math.imul(s1, 5)` and `Math.imul(..., 9)`. |

### 3.3 Verdict for Counter-Battery

**Choose `sfc32` seeded via `SplitMix32`:**
- Zero `Math.imul` overhead in the hot loop (pure 32-bit shifts, adds, and XORs — blazingly fast in V8/Node/browsers).
- No forbidden all-zero state trap (the `counter` guarantees a minimum period of $2^{32}$ even if `a = b = c = 0`, and seeding via `SplitMix32` + 15 warm-up steps gives full diffusion immediately).
- No linear-complexity artifacts in low bits (unlike `xoshiro128**`), and vastly larger state/period than `Mulberry32`/`SplitMix32` alone.
- Trivial JSON-serializable state `[a, b, c, counter]` for deterministic Vitest snapshots, mid-match save/load, and undo/replay verification.

---

## 4. Reference Pure-TypeScript Implementations (`src/sim/`)

### 4.1 Deterministic PRNG (`SplitMix32` Seeder + `sfc32` Engine)

```ts
export interface RngState {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly counter: number;
}

/** Bijective 32-bit SplitMix32 step using hash-prospector lowbias32 constants. */
export function splitmix32Next(seed: number): [nextSeed: number, value: number] {
  const nextSeed = (seed + 0x9e3779b9) | 0;
  let z = nextSeed;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  z = z ^ (z >>> 15);
  return [nextSeed >>> 0, z >>> 0];
}

/** Create an sfc32 PRNG from a single 32-bit seed (with SplitMix32 expansion + 15-round warmup). */
export function createRng(seed: number) {
  let s = seed >>> 0;
  let a: number, b: number, c: number, counter: number;
  [s, a] = splitmix32Next(s);
  [s, b] = splitmix32Next(s);
  [s, c] = splitmix32Next(s);
  [, counter] = splitmix32Next(s);

  const rng = createRngFromState({ a, b, c, counter });
  for (let i = 0; i < 15; i++) rng.nextUint32(); // Chris Doty-Humphrey warmup
  return rng;
}

/** Restore an sfc32 PRNG from an exact serialized state snapshot. */
export function createRngFromState(initial: RngState) {
  let a = initial.a | 0;
  let b = initial.b | 0;
  let c = initial.c | 0;
  let counter = initial.counter | 0;

  function nextUint32(): number {
    const t = (((a + b) | 0) + counter) | 0;
    counter = (counter + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  }

  return {
    nextUint32,
    /** Uniform double in [0, 1). */
    nextFloat(): number {
      return nextUint32() / 4294967296;
    },
    /** Uniform double in [min, max). */
    range(min: number, max: number): number {
      return min + (nextUint32() / 4294967296) * (max - min);
    },
    getState(): RngState {
      return { a: a >>> 0, b: b >>> 0, c: c >>> 0, counter: counter >>> 0 };
    },
  };
}
```

### 4.2 Exact `PlaneGeometry`-Matched Heightmap Sampler (`Float32Array`)

```ts
export interface Heightmap {
  readonly width: number;   // world X span
  readonly depth: number;   // world Z span
  readonly gridX: number;   // widthSegments
  readonly gridY: number;   // heightSegments
  readonly heights: Float32Array; // length = (gridX + 1) * (gridY + 1)
}

/**
 * Exact barycentric elevation matching THREE.PlaneGeometry(width, depth, gridX, gridY)
 * after geometry.rotateX(-Math.PI / 2). Diagonal runs b(0,1)-d(1,0) along u + v = 1.
 */
export function sampleHeight(hm: Heightmap, x: number, z: number): number {
  const gx = ((x + hm.width * 0.5) / hm.width) * hm.gridX;
  const gz = ((z + hm.depth * 0.5) / hm.depth) * hm.gridY;

  const ix = Math.max(0, Math.min(hm.gridX - 1, Math.floor(gx)));
  const iy = Math.max(0, Math.min(hm.gridY - 1, Math.floor(gz)));
  const u = Math.max(0, Math.min(1, gx - ix));
  const v = Math.max(0, Math.min(1, gz - iy));

  const stride = hm.gridX + 1;
  const i00 = ix + stride * iy;       // a (0, 0)
  const i01 = ix + stride * (iy + 1); // b (0, 1)
  const i11 = i01 + 1;                // c (1, 1)
  const i10 = i00 + 1;                // d (1, 0)

  const h00 = hm.heights[i00];
  const h01 = hm.heights[i01];
  const h11 = hm.heights[i11];
  const h10 = hm.heights[i10];

  if (u + v <= 1) {
    // Triangle 1: (a, b, d)
    return h00 + u * (h10 - h00) + v * (h01 - h00);
  }
  // Triangle 2: (b, c, d)
  return h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
}
```

### 4.3 Analytical Kinematics Evaluator & Exact Chord-vs-Cell Triangle Check

```ts
export interface Vec3 { readonly x: number; readonly y: number; readonly z: number; }

export interface BallisticParams {
  readonly p0: Vec3;
  readonly v0: Vec3;
  readonly acc: Vec3;        // (windX, -gravity, windZ)
  readonly launchTime: number;
}

/** Single source of truth for ghost preview, AI solver, and fixed-dt flight stepping. */
export function evalBallisticPosition(b: BallisticParams, t: number): Vec3 {
  const tau = t - b.launchTime;
  const halfTauSq = 0.5 * tau * tau;
  return {
    x: b.p0.x + b.v0.x * tau + b.acc.x * halfTauSq,
    y: b.p0.y + b.v0.y * tau + b.acc.y * halfTauSq,
    z: b.p0.z + b.v0.z * tau + b.acc.z * halfTauSq,
  };
}
```

Inside the fixed-timestep loop (`dt = 1 / 60`), traverse each tick's chord `[pA, pB]` via 2D Amanatides & Woo DDA over grid cells `(ix, iy)`:
1. Reject cell immediately if `Math.min(yEnter, yExit) > Math.max(h00, h01, h10, h11)`.
2. Compute where `(u(s), v(s))` crosses `u + v = 1` (if $du + dv \ne 0$, $s_{\text{diag}} = \frac{1 - (u_0 + v_0)}{du + dv}$).
3. Split `[sEnter, sExit]` at $s_{\text{diag}}$ if $s_{\text{diag}} \in (s_{\text{enter}}, s_{\text{exit}})$.
4. On each resulting sub-segment (wholly inside one flat triangle), compute signed clearances $d_0 = y(s_0) - h_{\text{tri}}(s_0)$ and $d_1 = y(s_1) - h_{\text{tri}}(s_1)$. If $d_0 \le 0$ return $s_0$; if $d_1 \le 0$ return exact root $s^* = s_0 + (s_1 - s_0) \cdot \frac{d_0}{d_0 - d_1}$ (and optionally bisect $y(t) - H(x(t), z(t))$ on $[t_k + s_0\Delta t, t_k + s_1\Delta t]$ for exact parabolic curve precision).

---

## Primary Sources & References

- **Three.js `PlaneGeometry` Source Code** (`mrdoob/three.js`): [`src/geometries/PlaneGeometry.js`](https://github.com/mrdoob/three.js/blob/dev/src/geometries/PlaneGeometry.js) — authoritative vertex coordinate negation (`vertices.push(x, -y, 0)`) and triangle index winding (`indices.push(a, b, d); indices.push(b, c, d)`).
- **Three.js Official Docs:** [`PlaneGeometry`](https://threejs.org/docs/#api/en/geometries/PlaneGeometry) and [`BufferGeometry`](https://threejs.org/docs/#api/en/core/BufferGeometry) (`Float32Array` attribute storage).
- **Glenn Fiedler (Gaffer on Games):**
  - [*Fix Your Timestep!*](https://gafferongames.com/post/fix_your_timestep/) — fixed-timestep physics accumulator & render interpolation.
  - [*Integration Basics*](https://gafferongames.com/post/integration_basics/) — Explicit Euler, Semi-Implicit Euler, and RK4 stability & accuracy analysis.
- **John Amanatides & Andrew Woo (1987):** [*A Fast Voxel Traversal Algorithm for Ray Tracing*](https://diglib.eg.org/handle/10.2312/egtp.19871000) (Eurographics '87; full-text mirror on [ResearchGate](https://www.researchgate.net/publication/2611491_A_Fast_Voxel_Traversal_Algorithm_for_Ray_Tracing)) — canonical 2D/3D grid DDA traversal.
- **ECMA-262 (TC39 ECMAScript Language Specification):**
  - [§6.1.6.1 The Number Type](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type) — IEEE 754-2019 binary64 and `roundTiesToEven` exact arithmetic.
  - [§21.3.2.20 `Math.imul`](https://tc39.es/ecma262/#sec-math.imul) — exact 32-bit wrapping integer multiplication.
  - [§21.3.2.31 `Math.sin`](https://tc39.es/ecma262/#sec-math.sin) — `implementation-approximated` transcendental precision caveat.
  - [§21.3.2.32 `Math.sqrt`](https://tc39.es/ecma262/#sec-math.sqrt) — IEEE 754 correctly-rounded square root.
  - [§21.3.2.17 `Math.fround`](https://tc39.es/ecma262/#sec-math.fround) & [§23.2 TypedArray Objects](https://tc39.es/ecma262/#sec-typedarray-objects) — binary32 rounding and `Float32Array`.
- **MDN Web Docs (JavaScript Reference):** [`Math.imul()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/imul), [Unsigned right shift (`>>>`)](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Unsigned_right_shift), and [`Float32Array`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Float32Array).
- **David Blackman & Sebastiano Vigna (University of Milan):** [`xoshiro` / `xoroshiro` PRNG Generators](https://prng.di.unimi.it/) and [`xoshiro128starstar.c`](https://prng.di.unimi.it/xoshiro128starstar.c) — official reference implementation, period ($2^{128} - 1$), equidistribution, and low-bit linear complexity notes.
- **Chris Doty-Humphrey (PractRand):** [PractRand Project Page](http://pracrand.sourceforge.net/) and [`RNG_engines.txt`](http://pracrand.sourceforge.net/RNG_engines.txt) (mirror: [`MartyMacGyver/PractRand`](https://github.com/MartyMacGyver/PractRand/blob/master/doc/RNG_engines.txt)) — authoritative `sfc32` design, minimum/average period, and statistical evaluations.
- **Tommy Ettinger:** [Mulberry32 GitHub Gist](https://gist.github.com/tommyettinger/e6d3e8816da79b45bfe582384c2fe14a) — original Mulberry32 implementation and period/mixer discussion.
- **Chris Wellons (`skeeto`) & Community:** [`skeeto/hash-prospector` Issue #19](https://github.com/skeeto/hash-prospector/issues/19) — bijective low-bias 32-bit mixer constants (`0x21f0aaad`, `0x735a2d97`) for `SplitMix32`.
- **bryc:** [`bryc/code` — `jshash/PRNGs.md`](https://github.com/bryc/code/blob/master/jshash/PRNGs.md) — JavaScript 32-bit bitwise ports and comparative statistical notes for `sfc32`, `Mulberry32`, `SplitMix32`, and `xoshiro128**`.
