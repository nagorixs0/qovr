export interface CodecProbe {
  label: string;
  codec: string;
  supported: boolean;
  detail?: string;
}

export interface AdapterInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
}

export interface Capabilities {
  userAgent: string;
  secureContext: boolean;
  webgpu: boolean;
  adapter: AdapterInfo | null;
  webgl2: string | null;
  videoDecoder: boolean;
  codecs: CodecProbe[];
  htmlVideo: Record<string, string>;
  timestamp: string;
}

interface VideoDecoderLike {
  isConfigSupported(config: unknown): Promise<{ supported?: boolean }>;
}

const CODECS: Array<{ label: string; codec: string }> = [
  { label: "H.264 Baseline", codec: "avc1.42E01E" },
  { label: "H.264 Main", codec: "avc1.4D401F" },
  { label: "H.264 High", codec: "avc1.640028" },
  { label: "HEVC Main", codec: "hvc1.1.6.L93.B0" },
  { label: "VP9", codec: "vp09.00.10.08" },
  { label: "AV1 Main", codec: "av01.0.04M.08" },
];

function probeWebgl2(): string | null {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") as WebGL2RenderingContext | null;
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info") as {
      UNMASKED_RENDERER_WEBGL: number;
    } | null;
    const value = ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    return String(value);
  } catch {
    return null;
  }
}

function probeHtmlVideo(): Record<string, string> {
  try {
    const video = document.createElement("video");
    return {
      h264: video.canPlayType('video/mp4; codecs="avc1.640028"') || "no",
      hevc: video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') || "no",
      vp9: video.canPlayType('video/webm; codecs="vp09.00.10.08"') || "no",
      av1: video.canPlayType('video/mp4; codecs="av01.0.04M.08"') || "no",
    };
  } catch {
    return {};
  }
}

export async function probeCapabilities(): Promise<Capabilities> {
  const adapterInfo: AdapterInfo | null = await (async () => {
    try {
      if (!navigator.gpu) return null;
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: "high-performance",
      });
      if (!adapter) return null;
      const info = (adapter as unknown as { info?: GPUAdapterInfo }).info;
      if (!info) return null;
      return {
        vendor: info.vendor ?? "",
        architecture: info.architecture ?? "",
        device: info.device ?? "",
        description: info.description ?? "",
      };
    } catch {
      return null;
    }
  })();

  const decoder = (globalThis as { VideoDecoder?: VideoDecoderLike }).VideoDecoder;
  let codecs: CodecProbe[] = [];
  if (decoder) {
    codecs = await Promise.all(
      CODECS.map(async (entry) => {
        try {
          const result = await decoder.isConfigSupported({
            codec: entry.codec,
            codedWidth: 1920,
            codedHeight: 1080,
          });
          return { ...entry, supported: Boolean(result.supported) };
        } catch (error) {
          return {
            ...entry,
            supported: false,
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
  }

  return {
    userAgent: navigator.userAgent,
    secureContext: window.isSecureContext,
    webgpu: Boolean(navigator.gpu),
    adapter: adapterInfo,
    webgl2: probeWebgl2(),
    videoDecoder: Boolean(decoder),
    codecs,
    htmlVideo: probeHtmlVideo(),
    timestamp: new Date().toISOString(),
  };
}
