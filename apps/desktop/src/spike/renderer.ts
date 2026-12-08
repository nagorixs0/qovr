import { PREVIEW_SHADER } from "./shader";

export type PreviewMode = "pattern" | "video" | "blank";

export interface PreviewParams {
  saturation: number;
  vignette: number;
  grain: number;
  effect: boolean;
}

export interface PreviewStats {
  fps: number;
  cpuMs: number;
  uploadMs: number;
  rendered: number;
  width: number;
  height: number;
  dropped: number;
  totalFrames: number;
  adapter: string;
  mode: PreviewMode;
}

const UNIFORM_BYTES = 8 * 4;

export class PreviewRenderer {
  private canvas: HTMLCanvasElement;
  private onStats: (stats: PreviewStats) => void;

  private device!: GPUDevice;
  private context!: GPUCanvasContext;
  private pipeline!: GPURenderPipeline;
  private sampler!: GPUSampler;
  private uniformBuffer!: GPUBuffer;
  private texture!: GPUTexture;
  private bindGroup!: GPUBindGroup;

  private readonly uniforms = new Float32Array(8);
  private video: HTMLVideoElement | null = null;
  private mode: PreviewMode = "pattern";
  private params: PreviewParams = {
    saturation: 0.12,
    vignette: 0.22,
    grain: 0.02,
    effect: true,
  };

  private raf = 0;
  private startedAt = performance.now();
  private statsAt = performance.now();
  private frames = 0;
  private cpuAccum = 0;
  private uploadMs = 0;
  private rendered = 0;
  private dirty = true;
  private destroyed = false;
  private adapterLabel = "unknown";

  private constructor(canvas: HTMLCanvasElement, onStats: (stats: PreviewStats) => void) {
    this.canvas = canvas;
    this.onStats = onStats;
  }

  static async create(
    canvas: HTMLCanvasElement,
    onStats: (stats: PreviewStats) => void,
    onError?: (message: string) => void,
  ): Promise<PreviewRenderer> {
    const renderer = new PreviewRenderer(canvas, onStats);
    await renderer.init(onError);
    return renderer;
  }

  private async init(onError?: (message: string) => void): Promise<void> {
    if (!navigator.gpu) {
      throw new Error("navigator.gpu is undefined — WebGPU is not available in this webview.");
    }

    const adapter = await navigator.gpu.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter) {
      throw new Error("No suitable GPU adapter was returned by requestAdapter().");
    }

    const info = (adapter as unknown as { info?: GPUAdapterInfo }).info;
    if (info) {
      this.adapterLabel =
        [info.vendor, info.architecture, info.device].filter(Boolean).join(" · ") ||
        info.description ||
        "unknown";
    }

    this.device = await adapter.requestDevice();
    this.device.lost.then((lost) => {
      if (!this.destroyed) {
        onError?.(`GPU device lost (${lost.reason}): ${lost.message}`);
      }
    });

    const context = this.canvas.getContext("webgpu");
    if (!context) {
      throw new Error("Could not acquire a WebGPU canvas context.");
    }
    this.context = context;

    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device: this.device, format, alphaMode: "opaque" });

    const module = this.device.createShaderModule({ code: PREVIEW_SHADER });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter((message) => message.type === "error");
    if (errors.length > 0) {
      throw new Error(
        `WGSL compile error: ${errors
          .map((message) => `line ${message.lineNum}:${message.linePos} ${message.message}`)
          .join(" | ")}`,
      );
    }

    this.pipeline = this.device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_main", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });

    this.sampler = this.device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });

    this.uniformBuffer = this.device.createBuffer({
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.texture = this.device.createTexture({
      size: [1, 1, 1],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.writeTexture(
      { texture: this.texture },
      new Uint8Array([16, 16, 20, 255]),
      { bytesPerRow: 4 },
      [1, 1, 1],
    );

    this.rebuildBindGroup();
    this.configureSurface(1280, 720);
    this.startedAt = performance.now();
    this.statsAt = this.startedAt;
  }

  setParams(params: Partial<PreviewParams>): void {
    this.params = { ...this.params, ...params };
  }

  setVideo(video: HTMLVideoElement | null): void {
    this.video = video;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      this.configureSurface(video.videoWidth, video.videoHeight);
    }
    this.dirty = true;
  }

  setMode(mode: PreviewMode): void {
    this.mode = mode;
    if (mode === "pattern" || mode === "blank") {
      this.configureSurface(1280, 720);
    } else if (this.video && this.video.videoWidth > 0) {
      this.configureSurface(this.video.videoWidth, this.video.videoHeight);
    }
    this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  resetStats(): void {
    this.frames = 0;
    this.cpuAccum = 0;
    this.rendered = 0;
    this.uploadMs = 0;
    this.statsAt = performance.now();
  }

  start(): void {
    if (this.raf) return;
    this.startedAt = performance.now();
    this.statsAt = this.startedAt;
    this.raf = requestAnimationFrame(this.tick);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.texture?.destroy();
    this.uniformBuffer?.destroy();
    this.context?.unconfigure();
    this.device?.destroy();
  }

  private configureSurface(width: number, height: number): void {
    const cap = 1920;
    const scale = Math.min(1, cap / Math.max(width, height));
    this.canvas.width = Math.max(2, Math.round(width * scale));
    this.canvas.height = Math.max(2, Math.round(height * scale));
    this.canvas.style.aspectRatio = `${width} / ${height}`;
  }

  private ensureTexture(width: number, height: number): void {
    if (this.texture && this.texture.width === width && this.texture.height === height) {
      return;
    }
    this.texture?.destroy();
    this.texture = this.device.createTexture({
      size: [width, height, 1],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.rebuildBindGroup();
  }

  private rebuildBindGroup(): void {
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.texture.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
  }

  private tick = (now: number): void => {
    if (this.destroyed) return;

    const cpuStart = performance.now();

    if (this.mode === "video" && this.video && this.dirty && this.video.readyState >= 2) {
      this.uploadVideo();
      this.dirty = false;
    }

    this.updateUniforms(now);
    this.draw();

    this.frames += 1;
    this.rendered += 1;
    this.cpuAccum += performance.now() - cpuStart;

    if (now - this.statsAt >= 500) {
      this.emitStats(now);
    }

    this.raf = requestAnimationFrame(this.tick);
  };

  private uploadVideo(): void {
    const video = this.video;
    if (!video) return;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return;

    this.ensureTexture(width, height);
    const started = performance.now();
    try {
      this.device.queue.copyExternalImageToTexture(
        { source: video },
        { texture: this.texture },
        [width, height],
      );
      this.uploadMs = performance.now() - started;
    } catch {
      // A cross-origin frame can be rejected until the element is CORS-clean or
      // fully decoded. Keep the last good frame instead of breaking the loop.
      this.dirty = false;
    }
  }

  private updateUniforms(now: number): void {
    const uniforms = this.uniforms;
    uniforms[0] = this.canvas.width;
    uniforms[1] = this.canvas.height;
    uniforms[2] = (now - this.startedAt) / 1000;
    uniforms[3] = this.mode === "pattern" ? 1 : this.mode === "blank" ? 2 : 0;
    uniforms[4] = this.params.saturation;
    uniforms[5] = this.params.vignette;
    uniforms[6] = this.params.grain;
    uniforms[7] = this.params.effect ? 1 : 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniforms);
  }

  private draw(): void {
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.015, g: 0.02, b: 0.03, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private emitStats(now: number): void {
    const elapsed = now - this.statsAt;
    const fps = elapsed > 0 ? (this.frames * 1000) / elapsed : 0;
    const cpuMs = this.frames > 0 ? this.cpuAccum / this.frames : 0;
    const quality = this.video?.getVideoPlaybackQuality?.();

    this.onStats({
      fps,
      cpuMs,
      uploadMs: this.uploadMs,
      rendered: this.rendered,
      width: this.canvas.width,
      height: this.canvas.height,
      dropped: quality?.droppedVideoFrames ?? 0,
      totalFrames: quality?.totalVideoFrames ?? 0,
      adapter: this.adapterLabel,
      mode: this.mode,
    });

    this.frames = 0;
    this.cpuAccum = 0;
    this.statsAt = now;
  }
}
