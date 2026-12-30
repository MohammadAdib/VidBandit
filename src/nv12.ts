import type { VideoSample } from 'mediabunny'

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

// Writes NV12 into an RGBA target S texels wide: the first H rows hold Y (four pixels per texel), the next H/2 rows
// hold interleaved U,V for 2×2 blocks (two blocks per texel). BT.709, limited range: what encoders expect from HD video.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 size;
out vec4 o;
vec3 px(float x, float y) { return texture(src, vec2((x + 0.5) / size.x, (y + 0.5) / size.y)).rgb; }
float luma(vec3 c) { return 16.0 / 255.0 + dot(c, vec3(0.1826, 0.6142, 0.0620)); }
vec2 chroma(vec3 c) {
  return vec2(128.0 / 255.0 + dot(c, vec3(-0.1006, -0.3386, 0.4392)), 128.0 / 255.0 + dot(c, vec3(0.4392, -0.3989, -0.0403)));
}
void main() {
  vec2 f = floor(gl_FragCoord.xy);
  float x = f.x * 4.0;
  if (f.y < size.y) {
    o = vec4(luma(px(x, f.y)), luma(px(x + 1.0, f.y)), luma(px(x + 2.0, f.y)), luma(px(x + 3.0, f.y)));
  } else {
    float y = (f.y - size.y) * 2.0;
    vec2 a = chroma((px(x, y) + px(x + 1.0, y) + px(x, y + 1.0) + px(x + 1.0, y + 1.0)) * 0.25);
    vec2 b = chroma((px(x + 2.0, y) + px(x + 3.0, y) + px(x + 2.0, y + 1.0) + px(x + 3.0, y + 1.0)) * 0.25);
    o = vec4(a, b);
  }
}`

/**
 * Turns pictures drawn on a canvas into NV12 video frames on the GPU. Video encoders work in NV12; handed RGB canvases
 * they convert each frame themselves, slowly (about 10 ms a 1080p frame), which made exports with effects or a new
 * size two to three times slower than plain ones. `width` and `height` must be even.
 */
export class Nv12Frames {
  private gl: WebGL2RenderingContext
  private tex: WebGLTexture
  private stride: number
  private rows: number
  private buf: Uint8Array

  private constructor(
    private width: number,
    private height: number,
    gl: WebGL2RenderingContext,
  ) {
    this.gl = gl
    this.stride = Math.ceil(width / 4)
    this.rows = height + height / 2
    this.buf = new Uint8Array(this.stride * 4 * this.rows)
    const g = gl
    const shader = (type: number, text: string) => {
      const s = g.createShader(type)!
      g.shaderSource(s, text)
      g.compileShader(s)
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const prog = g.createProgram()!
    g.attachShader(prog, shader(g.VERTEX_SHADER, VERTEX))
    g.attachShader(prog, shader(g.FRAGMENT_SHADER, FRAGMENT))
    g.linkProgram(prog)
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog) ?? 'program')
    g.useProgram(prog)
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer())
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW)
    g.enableVertexAttribArray(0)
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0)
    this.tex = g.createTexture()!
    g.bindTexture(g.TEXTURE_2D, this.tex)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE)
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false)
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    g.uniform2f(g.getUniformLocation(prog, 'size'), width, height)
    g.viewport(0, 0, this.stride, this.rows)
  }

  /** Null where WebGL2 isn't available; callers then hand the canvas to the encoder as before. */
  static create(width: number, height: number): Nv12Frames | null {
    if (width % 2 || height % 2 || typeof OffscreenCanvas === 'undefined') return null
    try {
      const canvas = new OffscreenCanvas(Math.ceil(width / 4), height + height / 2)
      const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, premultipliedAlpha: false })
      return gl ? new Nv12Frames(width, height, gl) : null
    } catch {
      return null
    }
  }

  /** The picture on `src` (at width × height) as a frame carrying the sample's timing, or null if the GPU gave out. */
  frame(src: TexImageSource, sample: VideoSample): VideoFrame | null {
    const g = this.gl
    if (g.isContextLost()) return null
    try {
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src)
      g.drawArrays(g.TRIANGLE_STRIP, 0, 4)
      g.readPixels(0, 0, this.stride, this.rows, g.RGBA, g.UNSIGNED_BYTE, this.buf)
      const rowBytes = this.stride * 4
      return new VideoFrame(this.buf, {
        format: 'NV12',
        codedWidth: this.width,
        codedHeight: this.height,
        layout: [
          { offset: 0, stride: rowBytes },
          { offset: rowBytes * this.height, stride: rowBytes },
        ],
        timestamp: Math.round(sample.timestamp * 1e6),
        duration: sample.duration > 0 ? Math.round(sample.duration * 1e6) : undefined,
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
      })
    } catch {
      return null
    }
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
