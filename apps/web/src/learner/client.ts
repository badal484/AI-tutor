import { LearnerCoreApi, type Fetcher } from "@ai-tutor/core";
import { API_URL } from "../api.js";

export { POLICY_VERSION } from "@ai-tutor/core";

/** The learner API client for the browser: recordings and exports become object URLs. */
export class LearnerApi extends LearnerCoreApi {
  constructor(token: () => Promise<string | null>, base = API_URL, fetcher?: Fetcher) {
    super({ token, base, device: "web", ...(fetcher ? { fetcher } : {}) });
  }

  /** One answer's recording as a playable URL: a signed link, or the bytes as an object URL. */
  turnAudio = async (id: string, idx: number): Promise<string> => {
    const a = await this.turnAudioSource(id, idx);
    return a.kind === "url" ? a.url : URL.createObjectURL(a.blob);
  };

  exportStatus = async (id: string) => {
    const e = await this.exportFile(id);
    return e.ready ? { ready: true as const, url: URL.createObjectURL(e.blob) } : { ready: false as const };
  };
}
