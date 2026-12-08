/**
 * Fullscreen preview shader.
 *
 * Mode 0: texture (video frame)
 * Mode 1: procedural test pattern (works without any media)
 * Mode 2: blank (gap / offline clip)
 *
 * Uniform layout (32 bytes):
 *   0  resolution.x
 *   1  resolution.y
 *   2  time (seconds)
 *   3  mode (0 = video, 1 = pattern, 2 = blank)
 *   4  saturation (-1..1)
 *   5  vignette (0..1)
 *   6  grain (0..1)
 *   7  effect enabled (0/1)
 */
export const PREVIEW_SHADER = /* wgsl */ `
struct Uniforms {
  resolution: vec2<f32>,
  time: f32,
  mode: f32,
  saturation: f32,
  vignette: f32,
  grain: f32,
  effect: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  return vec4<f32>(positions[index], 0.0, 1.0);
}

fn hash21(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

fn pattern(uv: vec2<f32>, t: f32) -> vec3<f32> {
  let r = step(0.5, fract(uv.x * 7.0 + t * 0.05));
  let g = step(0.5, fract(uv.x * 5.0 - t * 0.03));
  let b = step(0.5, fract(uv.x * 3.0 + 0.25));
  let bars = vec3<f32>(r, g, b);

  let grid = vec3<f32>(
    step(0.985, fract(uv.x * 16.0)),
    step(0.985, fract(uv.y * 9.0)),
    0.0
  ) * 0.55;

  let center = vec2<f32>(0.5 + 0.2 * sin(t * 0.7), 0.5 + 0.15 * cos(t * 0.9));
  let d = distance(uv, center);
  let ring = smoothstep(0.014, 0.0, abs(d - 0.22)) * vec3<f32>(1.0, 0.85, 0.2);

  return bars * 0.55 + grid + ring;
}

@fragment
fn fs_main(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = frag.xy / u.resolution;
  var color: vec3<f32>;

  if (u.mode > 1.5) {
    // Gap or offline clip: clear to near-black graphite.
    color = vec3<f32>(0.03, 0.035, 0.045);
  } else if (u.mode > 0.5) {
    color = pattern(uv, u.time);
  } else {
    color = textureSample(src, samp, uv).rgb;
  }

  if (u.effect > 0.5 && u.mode < 1.5) {
    let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
    color = mix(vec3<f32>(luma), color, 1.0 + u.saturation);

    let d = distance(uv, vec2<f32>(0.5, 0.5));
    let vig = smoothstep(0.78, 0.28, d) * u.vignette;
    color = color * (1.0 - vig);

    let n = hash21(uv * u.resolution + vec2<f32>(u.time * 61.7, u.time * 37.3));
    color = color + (n - 0.5) * u.grain;
  }

  return vec4<f32>(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;
