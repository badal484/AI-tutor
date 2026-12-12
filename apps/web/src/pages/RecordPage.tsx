import { useEffect, useRef, useState } from "react";
import { ApiFailure, uploadAnswer, type PilotConfig } from "../api.js";
import { CONSENT_TEXT, CONSENT_VERSION } from "../consent.js";
import { useCountdown, useStoredState } from "../hooks.js";
import {
  ACCENT_LABELS,
  extensionFor,
  formatClock,
  HALF_BANDS,
  pickMimeType,
  speakerCodeProblem,
} from "../lib.js";

type Phase = "form" | "prep" | "recording" | "review" | "uploading" | "done";

const PREP_SECONDS = 60; // Part 2: one minute to prepare
const SPEAK_SECONDS: Record<number, number> = { 1: 60, 2: 120, 3: 90 };

interface Props {
  config: PilotConfig;
  mode: "record" | "upload";
}

/** One volunteer answer: metadata and consent, then record (with the Part 2 timings) or pick a file. */
export function RecordPage({ config, mode }: Props) {
  const [token, setToken] = useStoredState("aitutor.recorderToken");
  const [speakerCode, setSpeakerCode] = useState("");
  const [firstLanguage, setFirstLanguage] = useState("");
  const [accentGroup, setAccentGroup] = useState("");
  const [selfBand, setSelfBand] = useState("");
  const [questionId, setQuestionId] = useState(config.questions[0]?.id ?? "");
  const [customQuestion, setCustomQuestion] = useState("");
  const [customPart, setCustomPart] = useState("2");
  const [referenceTranscript, setReferenceTranscript] = useState("");
  const [consentAudio, setConsentAudio] = useState(false);
  const [consentResearch, setConsentResearch] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [audio, setAudio] = useState<{ blob: Blob; url: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; durationMs: number } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const idempotencyKey = useRef(crypto.randomUUID());

  const q = questionId === "custom" ? null : config.questions.find((x) => x.id === questionId);
  const part = q ? q.part : Number(customPart);
  const questionText = q ? q.question : customQuestion.trim();

  const prepLeft = useCountdown(PREP_SECONDS, phase === "prep", () => void startRecording());
  const speakLeft = useCountdown(SPEAK_SECONDS[part] ?? 120, phase === "recording", () => stopRecording());

  useEffect(() => () => recorder.current?.stream.getTracks().forEach((t) => t.stop()), []);

  const problems = [
    !token && "Enter the recorder access code",
    speakerCodeProblem(speakerCode),
    firstLanguage.trim().length < 2 && "Enter the first language",
    !accentGroup && "Pick an accent group",
    questionText.length < 5 && "Pick or type a question",
    !consentAudio && "Consent to storing the recording is needed",
    !consentResearch && "Consent to research use is needed",
  ].filter((p): p is string => !!p);

  async function startRecording() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      });
      const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = rec.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunks.current, { type });
        setAudio({ blob, url: URL.createObjectURL(blob), name: `answer.${extensionFor(type)}` });
        setPhase("review");
      };
      rec.start(1000);
      recorder.current = rec;
      setPhase("recording");
    } catch (e) {
      setError(`The microphone isn't available: ${(e as Error).message}`);
      setPhase("form");
    }
  }

  function stopRecording() {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }

  function begin() {
    if (problems.length) return;
    if (part === 2) setPhase("prep");
    else void startRecording();
  }

  function pickFile(f: File | undefined) {
    if (!f) return;
    setAudio({ blob: f, url: URL.createObjectURL(f), name: f.name });
    setPhase("review");
  }

  async function send() {
    if (!audio) return;
    setPhase("uploading");
    setError(null);
    try {
      const fields: Record<string, string> = {
        speakerCode: speakerCode.trim(),
        firstLanguage: firstLanguage.trim(),
        accentGroup,
        part: String(part),
        question: q?.bullets ? `${q.question}\nYou should say: ${q.bullets.join("; ")}` : questionText,
        selfReportedBand: selfBand,
        consentAudio: String(consentAudio),
        consentResearch: String(consentResearch),
        consentVersion: CONSENT_VERSION,
        source: mode === "record" ? "recorded" : "uploaded",
      };
      if (referenceTranscript.trim()) fields.referenceTranscript = referenceTranscript.trim();
      setResult(await uploadAnswer(token, fields, audio.blob, audio.name, idempotencyKey.current));
      setPhase("done");
    } catch (e) {
      setError(
        e instanceof ApiFailure ? e.message : `Upload failed: ${(e as Error).message}. You can try again.`,
      );
      setPhase("review");
    }
  }

  function another() {
    setAudio(null);
    setResult(null);
    setSpeakerCode("");
    setSelfBand("");
    setReferenceTranscript("");
    setConsentAudio(false);
    setConsentResearch(false);
    idempotencyKey.current = crypto.randomUUID();
    setPhase("form");
  }

  if (phase === "done" && result) {
    return (
      <section>
        <h2>Saved</h2>
        <p>
          The answer is saved ({Math.round(result.durationMs / 1000)} seconds). Thank you. The trainers will
          grade it without seeing any AI score.
        </p>
        <button onClick={another}>Record another answer</button>
      </section>
    );
  }

  if (phase === "prep" || phase === "recording") {
    return (
      <section className="stage">
        <CueCard question={q?.question ?? questionText} bullets={q?.bullets} />
        {phase === "prep" ? (
          <>
            <p className="clock">{formatClock(prepLeft)}</p>
            <p>Prepare your answer. You can make notes. Recording starts when the minute is up.</p>
            <button onClick={() => void startRecording()}>Start speaking now</button>
          </>
        ) : (
          <>
            <p className="clock recording">● {formatClock(speakLeft)}</p>
            <p>Speak until the time is up, or stop when you have finished.</p>
            <button onClick={stopRecording}>Stop</button>
          </>
        )}
      </section>
    );
  }

  const disabled = phase !== "form" && phase !== "review";
  return (
    <section>
      <h2>{mode === "record" ? "Record an answer" : "Upload a recording"}</h2>
      <fieldset disabled={disabled}>
        <label>
          Recorder access code
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label>
          Speaker code <small>(a pseudonym such as SA-014, never a name)</small>
          <input value={speakerCode} onChange={(e) => setSpeakerCode(e.target.value)} />
        </label>
        <label>
          First language
          <input
            value={firstLanguage}
            onChange={(e) => setFirstLanguage(e.target.value)}
            placeholder="e.g. Tamil"
          />
        </label>
        <label>
          Accent group
          <select value={accentGroup} onChange={(e) => setAccentGroup(e.target.value)}>
            <option value="">Choose…</option>
            {config.accentGroups.map((g) => (
              <option key={g} value={g}>
                {ACCENT_LABELS[g] ?? g}
              </option>
            ))}
          </select>
        </label>
        <label>
          Self-reported band <small>(optional, e.g. from a past test)</small>
          <select value={selfBand} onChange={(e) => setSelfBand(e.target.value)}>
            <option value="">Not given</option>
            {HALF_BANDS.filter((b) => b >= 3).map((b) => (
              <option key={b} value={b}>
                {b.toFixed(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Question
          <select value={questionId} onChange={(e) => setQuestionId(e.target.value)}>
            {config.questions.map((x) => (
              <option key={x.id} value={x.id}>
                Part {x.part}: {x.question}
              </option>
            ))}
            <option value="custom">Another question…</option>
          </select>
        </label>
        {questionId === "custom" && (
          <div className="row">
            <label>
              Part
              <select value={customPart} onChange={(e) => setCustomPart(e.target.value)}>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
              </select>
            </label>
            <label className="grow">
              Question text
              <input value={customQuestion} onChange={(e) => setCustomQuestion(e.target.value)} />
            </label>
          </div>
        )}
        {mode === "upload" && (
          <label>
            Human transcript <small>(optional; used to measure speech-to-text accuracy by accent)</small>
            <textarea
              rows={4}
              value={referenceTranscript}
              onChange={(e) => setReferenceTranscript(e.target.value)}
            />
          </label>
        )}
        <div className="consent">
          <h3>Consent</h3>
          <ul>
            {CONSENT_TEXT.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <label className="check">
            <input
              type="checkbox"
              checked={consentAudio}
              onChange={(e) => setConsentAudio(e.target.checked)}
            />
            The speaker agrees to the recording being stored as described.
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={consentResearch}
              onChange={(e) => setConsentResearch(e.target.checked)}
            />
            The speaker agrees to it being used to test and improve the scorer.
          </label>
        </div>
      </fieldset>

      {phase === "form" && problems.length > 0 && (
        <ul className="hint">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {error && <p className="error">{error}</p>}

      {phase === "form" &&
        (mode === "record" ? (
          <button disabled={problems.length > 0} onClick={begin}>
            {part === 2 ? "Start: one minute to prepare" : "Start recording"}
          </button>
        ) : (
          <label className="file">
            Choose an audio file (webm, m4a, mp3, wav, ogg)
            <input
              type="file"
              accept="audio/*"
              disabled={problems.length > 0}
              onChange={(e) => pickFile(e.target.files?.[0])}
            />
          </label>
        ))}

      {(phase === "review" || phase === "uploading") && audio && (
        <div className="review">
          <audio controls src={audio.url} />
          <div className="row">
            <button onClick={() => void send()} disabled={phase === "uploading" || problems.length > 0}>
              {phase === "uploading" ? "Saving…" : "Save this answer"}
            </button>
            <button
              className="secondary"
              disabled={phase === "uploading"}
              onClick={() => (setAudio(null), setPhase("form"))}
            >
              Discard and start again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function CueCard({ question, bullets }: { question: string; bullets?: string[] | undefined }) {
  return (
    <div className="cue">
      <p>
        <strong>{question}</strong>
      </p>
      {bullets && (
        <>
          <p>You should say:</p>
          <ul>
            {bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
