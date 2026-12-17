import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Film, FolderOpen, Palette, Timer, TriangleAlert, Wrench } from "lucide-react";
import { useNavigate } from "react-router";
import { F1Header } from "../components/F1Header";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import type { AnswerOption, BypassResult, MatchPair, PromptType, RoundBypass, Theme, TimerRound, TimerVideoSlot } from "../types/theme";
import { applyBrandColor, applyCachedBrandColor, BRAND_PRESETS, DEFAULT_BRAND_COLOR, normalizeHex } from "../utils/brandColor";
import { fileToUploadableImage } from "../utils/image";
import {
  checkImageFile,
  exportGameJson,
  getGame,
  isPairComplete,
  makeDemoGame,
  makeEmptyAnswer,
  makeEmptyPair,
  NoGameError,
  parseImportedPairs,
  readLegacyLocalGame,
  saveGame,
  sideComplete,
  uploadImage,
  uploadVideo,
  VIDEO_EXTS,
  VIDEO_MAX_MB,
  BYPASS_RESULTS,
} from "../utils/gameStore";
import { inspectVideo } from "../utils/videoCheck";
import { canConvertVideo, ConvertCanceled, convertForPi, convertUnavailableReason, formatMB } from "../utils/videoConvert";

// ช่อง VDO ของเกมจับเวลา (/timed) เรียงตามลำดับที่ผู้เล่นเจอ
// bypass ผลกล้องของเกมจับเวลา (แยกรอบ) — ผลที่ติ๊กถือว่าผ่านรอบนั้น
const BYPASS_LABEL: Record<BypassResult, string> = {
  NG: "NG — กล้องตอบว่าไม่ผ่าน",
  TIMEOUT: "กล้องไม่ตอบ (หมดเวลา)",
  BOTH: "OK และ NG ขึ้นพร้อมกัน",
  STUCK: "สัญญาณค้างอยู่ก่อนสั่งถ่าย",
  ERROR: "ตรวจไม่ได้ (GPIO / เชื่อมต่อไม่ได้)",
};
const BYPASS_ROUNDS: { round: TimerRound; label: string }[] = [
  { round: "before", label: "BEFORE" },
  { round: "after", label: "AFTER" },
];

function RoundBypassField({ label, value, onChange }: { label: string; value: RoundBypass; onChange: (v: RoundBypass) => void }) {
  const active = value.skipCamera || value.pass.length > 0;
  const togglePass = (r: BypassResult, on: boolean) =>
    onChange({ ...value, pass: BYPASS_RESULTS.filter((x) => (x === r ? on : value.pass.includes(x))) });
  return (
    <div
      className={`space-y-2 rounded-sm border-2 p-3 text-sm ${
        active ? "border-f1-wrong bg-f1-bad-bg text-f1-bad" : "border-f1-line bg-white text-zinc-700"
      }`}
    >
      <p className="f1-font-display font-bold">bypass รอบ {label}</p>
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5 size-4"
          checked={value.skipCamera}
          onChange={(e) => onChange({ ...value, skipCamera: e.target.checked })}
        />
        <span>
          <span className="font-bold">ไม่ใช้กล้อง</span> — กด "เสร็จ" แล้วผ่านรอบนี้ทันที (ไม่นับ 3 2 1 เอามือออก ไม่ถ่ายรูป)
        </span>
      </label>
      <fieldset disabled={value.skipCamera} className="space-y-1 pl-6 disabled:opacity-40">
        <p className="text-xs">ใช้กล้องตามปกติ แต่ถือว่า<strong>ผ่าน</strong>เมื่อได้ผลเหล่านี้ (ยังถ่ายรูปและโชว์ผลจริง):</p>
        {BYPASS_RESULTS.map((r) => (
          <label key={r} className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4" checked={value.pass.includes(r)} onChange={(e) => togglePass(r, e.target.checked)} />
            {BYPASS_LABEL[r]}
          </label>
        ))}
        <div className="flex gap-3 pt-1 text-xs">
          <button type="button" className="underline" onClick={() => onChange({ ...value, pass: [...BYPASS_RESULTS] })}>
            ติ๊กทั้งหมด
          </button>
          <button type="button" className="underline" onClick={() => onChange({ ...value, pass: [] })}>
            ล้าง
          </button>
        </div>
      </fieldset>
      {active && (
        <p className="flex items-center gap-1 text-xs font-bold">
          <TriangleAlert className="size-3.5" /> เปิดอยู่: ผู้เล่นผ่านรอบ {label} ได้โดยไม่ต้องได้ OK — ปิดเมื่อ hardware แยก OK/NG ได้แล้ว
        </p>
      )}
    </div>
  );
}

const TIMER_VIDEO_FIELDS: { slot: TimerVideoSlot; title: string }[] = [
  { slot: "beforeIntro", title: "VDO สอนก่อนรอบ BEFORE (เล่นก่อนขึ้นปุ่มเริ่มจับเวลา)" },
  { slot: "afterIntro", title: "VDO สอนก่อนรอบ AFTER" },
  { slot: "okBefore", title: "VDO เมื่อรอบ BEFORE ตรวจได้ OK" },
  { slot: "ngBefore", title: "VDO เมื่อรอบ BEFORE ตรวจได้ NG / ไม่ตอบ (แล้วให้จับ BEFORE ใหม่)" },
  { slot: "okAfter", title: "VDO เมื่อรอบ AFTER ตรวจได้ OK" },
  { slot: "ngAfter", title: "VDO เมื่อรอบ AFTER ตรวจได้ NG / ไม่ตอบ (แล้วให้จับ AFTER ใหม่)" },
  { slot: "summaryFaster", title: "VDO สรุปผล เมื่อ AFTER เร็วขึ้น" },
  { slot: "summarySlower", title: "VDO สรุปผล เมื่อ AFTER ไม่เร็วขึ้น" },
];

const MIN_PAIRS = 2;
const MIN_ANSWERS = 2;

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}
const TYPE_LABEL: Record<PromptType, string> = { text: "ข้อความ", image: "รูปภาพ", mixed: "ผสม (ภาพ + ข้อความ)" };

interface SideFieldsProps {
  title: string;
  type: PromptType;
  text: string;
  image?: string;
  onType: (t: PromptType) => void;
  onText: (v: string) => void;
  onImage: (v: string | undefined) => void;
  onUpload: (file: File) => Promise<string | undefined>;
}

// เลือกรูป: ใส่ลิงก์หรืออัปโหลด + ตัวอย่าง + ลบรูป — ใช้ทั้งรูปในคำถาม/ตัวเลือก และรูปเฉลยรอบ AFTER ของ /timed
interface ImageInputProps {
  image?: string;
  onImage: (v: string | undefined) => void;
  onUpload: (file: File) => Promise<string | undefined>;
  label?: string;
}

function ImageInput({ image, onImage, onUpload, label = "รูปภาพ (ใส่ลิงก์หรืออัปโหลด)" }: ImageInputProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  async function handleUpload(file: File | null) {
    if (!file) return;
    setUploading(true);
    const url = await onUpload(file);
    setUploading(false);
    if (url) onImage(url);
  }
  return (
    <div className="space-y-2 text-sm text-zinc-700">
      <span>{label}</span>
      <div className="flex flex-wrap items-center gap-3">
        {image && (
          <img src={image} alt="" className="h-16 w-24 rounded-sm border-2 border-f1-line bg-zinc-100 object-contain" />
        )}
        <Input
          value={image && !image.startsWith("data:") ? image : ""}
          onChange={(e) => onImage(e.target.value || undefined)}
          placeholder={image?.startsWith("data:") ? "(ใช้รูปที่อัปโหลดอยู่)" : "วางลิงก์รูป https://..."}
          className="w-60 border-[#8B8B95] bg-white text-f1-ink"
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            setFileName(file ? file.name : null);
            handleUpload(file);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          size="sm"
          disabled={uploading}
          className="f1-font-display bg-f1-brand text-f1-on-brand hover:bg-f1-brand-dark"
          onClick={() => fileRef.current?.click()}
        >
          <FolderOpen /> เลือกรูปจากเครื่อง
        </Button>
        <span className="max-w-48 truncate text-xs text-f1-mute" title={fileName ?? undefined}>
          {uploading
            ? "กำลังอัปโหลด..."
            : fileName ?? (image ? "มีรูปอยู่แล้ว" : "ยังไม่ได้เลือกไฟล์")}
        </span>
        {image && (
          <Button
            variant="ghost"
            size="sm"
            className="text-f1-brand-ink hover:bg-f1-brand/10 hover:text-f1-brand-ink"
            onClick={() => {
              setFileName(null);
              onImage(undefined);
            }}
          >
            ลบรูป
          </Button>
        )}
      </div>
    </div>
  );
}

function SideFields({ title, type, text, image, onType, onText, onImage, onUpload }: SideFieldsProps) {
  const needsImage = type === "image" || type === "mixed";
  return (
    <div className="space-y-3 rounded-sm border border-f1-line bg-zinc-50 p-3">
      <p className="f1-font-display text-sm font-bold text-f1-ink">{title}</p>
      <div className="flex flex-wrap gap-2">
        {(["text", "image", "mixed"] as PromptType[]).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => onType(t)}
            className={`f1-font-display rounded-sm border px-3 py-1 text-xs font-medium ${
              type === t ? "border-f1-brand bg-f1-brand text-f1-on-brand" : "border-f1-line bg-white text-zinc-700"
            }`}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      <label className="block space-y-1 text-sm text-zinc-700">
        <span>{type === "image" ? "ข้อความกำกับภาพ (ไม่บังคับ แต่ใช้แสดงในรายการข้อผิด)" : "ข้อความ"}</span>
        <Input value={text} onChange={(e) => onText(e.target.value)} className="border-[#8B8B95] bg-white text-f1-ink" />
      </label>
      {needsImage && <ImageInput image={image} onImage={onImage} onUpload={onUpload} />}
    </div>
  );
}

// เหตุผลที่ข้อนี้ยังไม่สมบูรณ์ (ว่าง = เล่นได้) — กติกาเดียวกับ isPairComplete
function pairProblems(p: MatchPair): string[] {
  const out: string[] = [];
  if (!sideComplete(p.promptType, p.promptText, p.promptImage)) out.push("คำถามยังไม่ครบตามรูปแบบที่เลือก");
  if (p.answers.length < MIN_ANSWERS) out.push(`ต้องมีตัวเลือกอย่างน้อย ${MIN_ANSWERS} ตัว`);
  const bad = p.answers.flatMap((a, i) => (sideComplete(a.type, a.text, a.image) ? [] : [i + 1]));
  if (bad.length > 0) out.push(`ตัวเลือกที่ ${bad.join(", ")} ยังไม่ครบตามรูปแบบที่เลือก`);
  const correct = p.answers.filter((a) => a.correct).length;
  if (correct !== 1) out.push(correct === 0 ? "ยังไม่ได้เลือกตัวที่ถูก" : "เลือกตัวที่ถูกได้ตัวเดียว");
  return out;
}

interface VideoFieldProps {
  title: string;
  video?: string;
  onVideo: (v: string | undefined) => void;
  onUpload: (file: File, onProgress: (percent: number) => void) => Promise<string | undefined>;
}

// ไฟล์ต้นฉบับที่จะแปลงในเครื่องรับได้ใหญ่กว่าเพดานอัปโหลด (แปลงแล้วไฟล์เล็กลง) — ที่อัปโหลดจริงยังต้องไม่เกิน VIDEO_MAX_MB
const SOURCE_MAX_MB = 2048;
// นอกจากชนิดที่อัปโหลดได้ตรง ๆ รับ .mov .mkv มาแปลงเป็น MP4 ก่อนได้
const SOURCE_EXTS = [...VIDEO_EXTS, ".mov", ".mkv"];

type VideoStep = "checking" | "converting" | "uploading";

// เลือก VDO → ตรวจว่าเล่นลื่นบนจอ Station (Pi 4) ไหม → ไม่ลื่นก็แปลงในเครื่องนี้ก่อน (videoConvert.ts) → อัปโหลด
function VideoField({ title, video, onVideo, onUpload }: VideoFieldProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<VideoStep | null>(null);
  const [percent, setPercent] = useState(0);
  // ปัญหาที่เจอในไฟล์ต้นฉบับ (แสดงเมื่อแปลงไม่ได้)
  const [warnings, setWarnings] = useState<string[]>([]);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // ไฟล์ต้นฉบับที่แปลงไม่สำเร็จ — ให้กด "อัปโหลดไฟล์เดิมไปก่อน" ได้
  const [fallbackFile, setFallbackFile] = useState<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const busy = step !== null;

  function reset() {
    setWarnings([]);
    setConvertError(null);
    setNote(null);
    setFallbackFile(null);
  }

  async function upload(file: File) {
    setStep("uploading");
    setPercent(0);
    const url = await onUpload(file, setPercent);
    setStep(null);
    if (url) onVideo(url);
    return Boolean(url);
  }

  async function handleFile(file: File | null) {
    if (!file) return;
    reset();
    if (file.size > SOURCE_MAX_MB * 1024 * 1024) {
      setConvertError(`ไฟล์ใหญ่เกิน ${SOURCE_MAX_MB / 1024}GB`);
      return;
    }
    setStep("checking");
    const found = await inspectVideo(file).catch(() => [] as string[]);
    const tooBig = file.size > VIDEO_MAX_MB * 1024 * 1024;
    const uploadable = VIDEO_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext));
    // ไฟล์ดีอยู่แล้ว อัปโหลดเลย
    if (found.length === 0 && !tooBig && uploadable) {
      await upload(file);
      return;
    }
    if (tooBig) found.push(`ไฟล์ใหญ่ ${formatMB(file.size)} เกินที่อัปโหลดได้ (${VIDEO_MAX_MB}MB)`);
    setWarnings(found);
    if (!canConvertVideo()) {
      setStep(null);
      setConvertError(convertUnavailableReason());
      if (!tooBig && uploadable) setFallbackFile(file);
      return;
    }
    setStep("converting");
    setPercent(0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await convertForPi(file, { onProgress: setPercent, signal: ctrl.signal });
      abortRef.current = null;
      if (await upload(res.file)) {
        setWarnings([]);
        setNote(
          res.reencoded
            ? `แปลงให้เล่นลื่นบนจอ Station แล้ว: ${res.from.width}×${res.from.height} ${formatMB(res.from.size)} → ${res.to.width}×${res.to.height} ${formatMB(res.to.size)}`
            : `จัดไฟล์ให้เริ่มเล่นได้ทันทีแล้ว (ภาพเดิม ไม่ลดคุณภาพ) ${formatMB(res.to.size)}`,
        );
      }
    } catch (e) {
      abortRef.current = null;
      setStep(null);
      setConvertError(e instanceof ConvertCanceled ? "ยกเลิกการแปลงแล้ว" : e instanceof Error ? e.message : "แปลง VDO ไม่สำเร็จ");
      if (!tooBig && uploadable) setFallbackFile(file);
    }
  }

  return (
    <div className="space-y-2 rounded-sm border border-f1-line bg-zinc-50 p-3 text-sm text-zinc-700">
      <p className="f1-font-display flex items-center gap-1.5 font-bold text-f1-ink">
        <Film className="size-4 text-f1-brand-ink" /> {title}
      </p>
      {video && <video src={video} controls preload="metadata" className="max-h-48 w-full rounded-sm bg-black" />}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={video ?? ""}
          onChange={(e) => onVideo(e.target.value || undefined)}
          placeholder="วางลิงก์ VDO หรืออัปโหลด"
          className="w-72 border-[#8B8B95] bg-white text-f1-ink"
        />
        <input
          ref={fileRef}
          type="file"
          accept={SOURCE_EXTS.join(",")}
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            handleFile(e.target.files?.[0] ?? null);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          size="sm"
          disabled={busy}
          className="f1-font-display bg-f1-brand text-f1-on-brand hover:bg-f1-brand-dark"
          onClick={() => fileRef.current?.click()}
        >
          <FolderOpen /> เลือก VDO จากเครื่อง
        </Button>
        {video && !busy && (
          <Button
            variant="ghost"
            size="sm"
            className="text-f1-brand-ink hover:bg-f1-brand/10 hover:text-f1-brand-ink"
            onClick={() => {
              reset();
              onVideo(undefined);
            }}
          >
            ลบ VDO
          </Button>
        )}
      </div>

      {(warnings.length > 0 || convertError) && !busy && (
        <div className="space-y-1 rounded-sm border border-f1-wrong/40 bg-f1-bad-bg p-2 text-xs text-f1-bad">
          {warnings.length > 0 && (
            <>
              <p className="font-bold">VDO นี้อาจกระตุกบนจอ Station (Raspberry Pi 4):</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </>
          )}
          {convertError && <p className="font-bold">{convertError}</p>}
          <p>
            แปลงเองได้ที่หน้า{" "}
            <a className="underline" href={`${import.meta.env.BASE_URL}convert`} target="_blank" rel="noreferrer">
              แปลง VDO
            </a>{" "}
            หรือลากไฟล์ไปวางบน <code>tools/convert-video.bat</code> (ดู VIDEO_GUIDE.md)
          </p>
          {fallbackFile && (
            <Button
              size="sm"
              variant="outline"
              className="mt-1 border-f1-wrong/50 bg-white text-f1-bad hover:bg-white"
              onClick={() => {
                const f = fallbackFile;
                reset();
                void upload(f);
              }}
            >
              อัปโหลดไฟล์เดิมไปก่อน
            </Button>
          )}
        </div>
      )}
      {note && !busy && <p className="rounded-sm bg-f1-ok-bg p-2 text-xs text-f1-ok-ink">✓ {note}</p>}

      {busy ? (
        <div className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200">
            <div
              className="h-full w-full origin-left bg-f1-brand transition-transform"
              style={{ transform: `scaleX(${step === "checking" ? 0 : percent / 100})` }}
            />
          </div>
          <div className="flex items-center gap-3">
            <p className="f1-font-mono text-xs text-f1-mute">
              {step === "checking" && "กำลังตรวจไฟล์…"}
              {step === "converting" && `กำลังแปลงให้เล่นลื่นบนจอ Station ${percent}% (ทำในเครื่องนี้ อย่าปิดหน้า)`}
              {step === "uploading" && `กำลังอัปโหลด ${percent}%`}
            </p>
            {step === "converting" && (
              <Button variant="ghost" size="sm" className="h-6 text-xs text-f1-mute" onClick={() => abortRef.current?.abort()}>
                ยกเลิก
              </Button>
            )}
          </div>
        </div>
      ) : (
        <p className="text-xs text-f1-mute">
          เลือกไฟล์ VDO ได้เลย ({SOURCE_EXTS.join(" ")}) — ถ้าไฟล์ใหญ่/ไม่ใช่ H.264 ระบบจะแปลงให้เล่นลื่นบนจอ Station ก่อนอัปโหลดเอง ·
          อัปโหลดได้ไม่เกิน {VIDEO_MAX_MB}MB
        </p>
      )}
    </div>
  );
}

export function EditPage() {
  const navigate = useNavigate();
  const [game, setGame] = useState<Theme | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (game) return;
    getGame()
      .then(setGame)
      .catch((e) => {
        if (!(e instanceof NoGameError)) {
          setLoadError(errorText(e, "โหลดชุดคำถามไม่ได้"));
          return;
        }
        const legacy = readLegacyLocalGame();
        if (legacy) {
          setGame(legacy);
          setNotice("server ยังไม่มีชุดคำถาม — นำข้อมูลเดิมจากเครื่องนี้มาให้ กดอัปโหลดเพื่อขึ้น server");
        } else {
          setGame(makeDemoGame());
          setNotice("server ยังไม่มีชุดคำถาม — เริ่มจากชุดตัวอย่าง F1 แก้แล้วกดอัปโหลด");
        }
      });
  }, [game]);

  // ดูตัวอย่างสีธีมทันทีที่เลือก (ยังไม่ cache) — ออกจากหน้าโดยไม่บันทึกจะกลับเป็นสีเดิม
  const brandColor = game?.brandColor;
  useEffect(() => {
    if (game) applyBrandColor(brandColor, false);
  }, [brandColor, !!game]);
  useEffect(() => () => applyCachedBrandColor(), []);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(t);
  }, [status]);

  async function handleUploadImage(file: File): Promise<string | undefined> {
    const invalid = checkImageFile(file);
    if (invalid) {
      setStatus(invalid);
      return undefined;
    }
    try {
      return await uploadImage(await fileToUploadableImage(file));
    } catch (e) {
      setStatus(errorText(e, "อัปโหลดรูปไม่สำเร็จ"));
      return undefined;
    }
  }

  async function handleUploadVideo(file: File, onProgress: (percent: number) => void): Promise<string | undefined> {
    try {
      return await uploadVideo(file, onProgress);
    } catch (e) {
      setStatus(errorText(e, "อัปโหลด VDO ไม่สำเร็จ"));
      return undefined;
    }
  }

  if (!game) {
    return (
      <div className="f1-paper-bg min-h-screen">
        <F1Header />
        <main className="mx-auto max-w-3xl p-6 text-zinc-700">{loadError ?? "กำลังโหลด..."}</main>
      </div>
    );
  }

  function updatePair(pairId: string, patch: Partial<MatchPair>) {
    setGame((prev) =>
      prev
        ? { ...prev, pairs: prev.pairs.map((p) => (p.id === pairId ? { ...p, ...patch } : p)) }
        : prev,
    );
  }

  function addPair() {
    setGame((prev) => (prev ? { ...prev, pairs: [...prev.pairs, makeEmptyPair()] } : prev));
  }

  function removePair(pairId: string) {
    setGame((prev) =>
      prev && prev.pairs.length > MIN_PAIRS
        ? { ...prev, pairs: prev.pairs.filter((p) => p.id !== pairId) }
        : prev,
    );
  }

  function movePair(pairId: string, delta: -1 | 1) {
    setGame((prev) => {
      if (!prev) return prev;
      const from = prev.pairs.findIndex((p) => p.id === pairId);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= prev.pairs.length) return prev;
      const pairs = [...prev.pairs];
      [pairs[from], pairs[to]] = [pairs[to], pairs[from]];
      return { ...prev, pairs };
    });
  }

  // ตัวที่ถูกเลือกได้ตัวเดียว — เลือกตัวใหม่ = ตัวอื่นกลายเป็นไม่ถูก
  function setCorrect(pairId: string, answerId: string) {
    setGame((prev) =>
      prev
        ? {
            ...prev,
            pairs: prev.pairs.map((p) =>
              p.id === pairId ? { ...p, answers: p.answers.map((a) => ({ ...a, correct: a.id === answerId })) } : p,
            ),
          }
        : prev,
    );
  }

  function updateAnswer(pairId: string, answerId: string, patch: Partial<AnswerOption>) {
    setGame((prev) =>
      prev
        ? {
            ...prev,
            pairs: prev.pairs.map((p) =>
              p.id === pairId
                ? { ...p, answers: p.answers.map((a) => (a.id === answerId ? { ...a, ...patch } : a)) }
                : p,
            ),
          }
        : prev,
    );
  }

  function addAnswer(pairId: string) {
    setGame((prev) =>
      prev
        ? {
            ...prev,
            pairs: prev.pairs.map((p) =>
              p.id === pairId ? { ...p, answers: [...p.answers, makeEmptyAnswer()] } : p,
            ),
          }
        : prev,
    );
  }

  function removeAnswer(pairId: string, answerId: string) {
    setGame((prev) =>
      prev
        ? {
            ...prev,
            pairs: prev.pairs.map((p) =>
              p.id === pairId && p.answers.length > MIN_ANSWERS
                ? {
                    ...p,
                    answers: (() => {
                      const removed = p.answers.find((a) => a.id === answerId);
                      const rest = p.answers.filter((a) => a.id !== answerId);
                      // ลบตัวที่ถูกทิ้ง → ให้ตัวแรกที่เหลือเป็นตัวถูกแทน (แก้ได้ทีหลัง)
                      return removed?.correct ? rest.map((a, i) => ({ ...a, correct: i === 0 })) : rest;
                    })(),
                  }
                : p,
            ),
          }
        : prev,
    );
  }

  async function handleSave() {
    if (!game) return;
    // ข้อที่ไม่สมบูรณ์บันทึกได้ (หน้าเล่นข้ามให้) แต่ต้องมีข้อที่เล่นได้อย่างน้อย 2 ข้อ
    if (game.pairs.filter(isPairComplete).length < MIN_PAIRS) {
      setStatus(`ต้องมีข้อที่สมบูรณ์อย่างน้อย ${MIN_PAIRS} ข้อถึงจะบันทึกได้ — ดูคำเตือนสีแดงในแต่ละข้อ`);
      return;
    }
    setSaving(true);
    try {
      await saveGame(game);
      applyBrandColor(game.brandColor);
      navigate("/");
    } catch (e) {
      setStatus(errorText(e, "อัปโหลดไม่สำเร็จ"));
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyJson() {
    if (!game) return;
    await navigator.clipboard.writeText(exportGameJson(game));
    setStatus("คัดลอก JSON แล้ว");
  }

  function handleDownloadJson() {
    if (!game) return;
    const blob = new Blob([exportGameJson(game)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "f1-dojo-pairs.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportFile(file: File | null) {
    if (!file || !game) return;
    try {
      const pairs = parseImportedPairs(await file.text());
      setGame({ ...game, pairs });
      setStatus(`นำเข้า ${pairs.length} ข้อแล้ว`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "นำเข้าไฟล์ไม่สำเร็จ");
    }
  }

  return (
    <div className="f1-paper-bg min-h-screen pb-16">
      <F1Header />
      <main className="mx-auto max-w-4xl space-y-4 p-6">
        <h1 className="f1-font-display flex items-center gap-2 text-2xl font-bold text-f1-ink">
          <Wrench className="size-6 text-f1-brand-ink" /> EDIT MODE • แก้ไขโจทย์
        </h1>
        {notice && (
          <p className="rounded-sm border border-f1-line bg-zinc-50 px-3 py-2 text-sm text-zinc-700">{notice}</p>
        )}

        <div className="grid gap-3 rounded-sm border-2 border-f1-line bg-white/90 p-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm text-zinc-700 sm:col-span-2">
            <span>ชื่อเกม</span>
            <Input
              value={game.name}
              onChange={(e) => setGame({ ...game, name: e.target.value })}
              className="border-[#8B8B95] bg-white text-f1-ink"
            />
          </label>
          <div className="space-y-2 text-sm text-zinc-700 sm:col-span-2">
            <span className="flex items-center gap-1.5">
              <Palette className="size-4 text-f1-brand-ink" /> สีธีม
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {BRAND_PRESETS.map((p) => {
                const active = (game.brandColor ?? DEFAULT_BRAND_COLOR) === p.color;
                return (
                  <button
                    key={p.color}
                    type="button"
                    title={p.name}
                    aria-label={`สีธีม ${p.name}`}
                    aria-pressed={active}
                    onClick={() => setGame({ ...game, brandColor: p.color })}
                    className={`flex items-center gap-1.5 rounded-full border-2 py-1 pl-1 pr-3 text-xs ${
                      active ? "border-f1-ink bg-zinc-100 font-bold text-f1-ink" : "border-f1-line bg-white"
                    }`}
                  >
                    <span className="size-5 rounded-full border border-black/15" style={{ backgroundColor: p.color }} />
                    {p.name}
                  </button>
                );
              })}
              <label className="flex items-center gap-1.5 rounded-full border-2 border-f1-line bg-white py-1 pl-1 pr-2 text-xs">
                <input
                  type="color"
                  aria-label="เลือกสีเอง"
                  value={game.brandColor ?? DEFAULT_BRAND_COLOR}
                  onChange={(e) => setGame({ ...game, brandColor: e.target.value })}
                  className="size-6 cursor-pointer rounded-full border-0 bg-transparent p-0"
                />
                <span>สีเอง</span>
                <Input
                  key={game.brandColor ?? DEFAULT_BRAND_COLOR}
                  defaultValue={game.brandColor ?? DEFAULT_BRAND_COLOR}
                  onBlur={(e) => {
                    const hex = normalizeHex(e.target.value);
                    if (hex) setGame({ ...game, brandColor: hex });
                    else e.target.value = game.brandColor ?? DEFAULT_BRAND_COLOR;
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  aria-label="รหัสสี hex"
                  className="f1-font-mono h-7 w-24 border-[#8B8B95] bg-white px-2 text-xs text-f1-ink"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-f1-mute">ตัวอย่าง:</span>
              <span className="f1-font-display rounded-md bg-f1-brand px-3 py-1 text-sm font-bold text-f1-on-brand">ปุ่มหลัก</span>
              <span className="text-sm font-bold text-f1-brand-ink">ตัวหนังสือสีธีม</span>
              <span className="f1-navy-bg rounded-md px-3 py-1 text-sm font-bold text-f1-brand-bright">บนแถบหัว</span>
            </div>
            <span className="block text-xs text-f1-mute">
              เห็นผลทันทีในหน้านี้ · กดอัปโหลดเพื่อใช้กับทุกจอ · ระบบปรับสีตัวหนังสือให้อ่านออกเองอัตโนมัติ
            </span>
          </div>
        </div>

        <h2 className="f1-font-display text-sm font-bold text-f1-ink">
          คำถาม ({game.pairs.filter(isPairComplete).length}/{game.pairs.length} ข้อพร้อมเล่น)
        </h2>

        {game.pairs.map((pair, idx) => {
          const problems = pairProblems(pair);
          return (
          <div
            key={pair.id}
            className={`space-y-3 rounded-sm border-2 bg-white/90 p-4 ${problems.length > 0 ? "border-f1-wrong" : "border-f1-line"}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="f1-font-display text-f1-ink">ข้อที่ {idx + 1}</span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="เลื่อนขึ้น"
                  className="text-f1-brand-ink hover:bg-f1-brand/10"
                  disabled={idx === 0}
                  onClick={() => movePair(pair.id, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="เลื่อนลง"
                  className="text-f1-brand-ink hover:bg-f1-brand/10"
                  disabled={idx === game.pairs.length - 1}
                  onClick={() => movePair(pair.id, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-f1-brand-ink hover:bg-f1-brand/10 hover:text-f1-brand-ink"
                  disabled={game.pairs.length <= MIN_PAIRS}
                  onClick={() => removePair(pair.id)}
                >
                  ลบข้อนี้
                </Button>
              </div>
            </div>

            {problems.length > 0 && (
              <div className="rounded-sm border border-red-200 bg-f1-bad-bg px-3 py-2 text-sm text-f1-bad">
                <p className="flex items-center gap-1.5 font-bold">
                  <TriangleAlert className="size-4" /> ข้อนี้ยังไม่สมบูรณ์ — จะไม่ถูกนำไปเล่น
                </p>
                <ul className="ml-6 list-disc">
                  {problems.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
            {!pair.video && (
              <p className="flex items-center gap-1.5 rounded-sm border border-f1-line bg-zinc-50 px-3 py-1.5 text-xs text-f1-mute">
                <TriangleAlert className="size-3.5" /> ข้อนี้ยังไม่มี VDO (ไม่บังคับ)
              </p>
            )}

            <div className="grid gap-3 md:grid-cols-2">
              <SideFields
                title="คำถาม"
                type={pair.promptType}
                text={pair.promptText}
                image={pair.promptImage}
                onType={(t) => updatePair(pair.id, { promptType: t })}
                onText={(v) => updatePair(pair.id, { promptText: v })}
                onImage={(v) => updatePair(pair.id, { promptImage: v })}
                onUpload={handleUploadImage}
              />
              <div className="space-y-2">
                {pair.answers.map((answer, aIdx) => (
                  <div key={answer.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs">
                        <input
                          type="radio"
                          name={`correct-${pair.id}`}
                          checked={Boolean(answer.correct)}
                          onChange={() => setCorrect(pair.id, answer.id)}
                          className="size-4 accent-[#15803D]"
                        />
                        <span className={answer.correct ? "font-bold text-f1-ok-ink" : "text-f1-mute"}>
                          {answer.correct ? "ตัวที่ถูก" : "ตั้งเป็นตัวที่ถูก"}
                        </span>
                      </label>
                      {pair.answers.length > MIN_ANSWERS && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-f1-brand-ink hover:bg-f1-brand/10 hover:text-f1-brand-ink"
                          onClick={() => removeAnswer(pair.id, answer.id)}
                        >
                          ลบตัวเลือกนี้
                        </Button>
                      )}
                    </div>
                    <SideFields
                      title={`ตัวเลือกที่ ${aIdx + 1}`}
                      type={answer.type}
                      text={answer.text}
                      image={answer.image}
                      onType={(t) => updateAnswer(pair.id, answer.id, { type: t })}
                      onText={(v) => updateAnswer(pair.id, answer.id, { text: v })}
                      onImage={(v) => updateAnswer(pair.id, answer.id, { image: v })}
                      onUpload={handleUploadImage}
                    />
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  className="border-f1-brand bg-white text-f1-brand-ink hover:bg-f1-brand/10"
                  onClick={() => addAnswer(pair.id)}
                >
                  + เพิ่มตัวเลือก
                </Button>
              </div>
            </div>

            <VideoField
              title="VDO ของข้อนี้ (ไม่บังคับ — เล่นจบก่อนถึงจะแสดงตัวเลือก ผู้เล่นข้ามไม่ได้)"
              video={pair.video}
              onVideo={(v) => updatePair(pair.id, { video: v })}
              onUpload={handleUploadVideo}
            />
            <VideoField
              title="VDO เฉลย (ไม่บังคับ — เล่นหลังตอบถูก จบแล้วค่อยไปข้อถัดไป ผู้เล่นข้ามไม่ได้)"
              video={pair.answerVideo}
              onVideo={(v) => updatePair(pair.id, { answerVideo: v })}
              onUpload={handleUploadVideo}
            />
          </div>
          );
        })}

        <Button
          variant="outline"
          className="border-f1-brand bg-white text-f1-brand-ink hover:bg-f1-brand/10"
          onClick={addPair}
        >
          + เพิ่มข้อ
        </Button>

        {/* เกมที่ 2 บนจอ Station: /I-DOJO/timed — ค่าตั้งเก็บใน JSON ก้อนเดียวกับชุดคำถาม บันทึกด้วยปุ่มอัปโหลดด้านล่าง */}
        <div className="space-y-3 rounded-sm border-2 border-f1-line bg-white/90 p-4">
          <h2 className="f1-font-display flex items-center gap-1.5 text-sm font-bold text-f1-ink">
            <Timer className="size-4 text-f1-brand-ink" /> เกมจับเวลา BEFORE / AFTER (/I-DOJO/timed)
          </h2>
          <p className="text-xs text-f1-mute">
            จับเวลา 2 รอบ · กด "เสร็จ" แล้วสั่งกล้องถ่ายรูปตรวจทุกรอบ — ได้ OK ไปต่อ, ได้ NG / ไม่ตอบ นาฬิการอบนั้นเดินต่อจนกด "เสร็จ" แล้วตรวจผ่าน ·
            ตั้งขา trigger / OK / NG ของกล้องที่หน้า{" "}
            <a href={`${import.meta.env.BASE_URL}gpio`} className="font-medium text-f1-brand-ink underline">
              GPIO
            </a>{" "}
            · VDO ช่องไหนไม่ใส่ = ข้ามช่วงนั้น
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {BYPASS_ROUNDS.map(({ round, label }) => (
              <RoundBypassField
                key={round}
                label={label}
                value={game.timer.bypass[round]}
                onChange={(v) => setGame((g) => (g ? { ...g, timer: { ...g.timer, bypass: { ...g.timer.bypass, [round]: v } } } : g))}
              />
            ))}
          </div>
          {TIMER_VIDEO_FIELDS.map(({ slot, title }) => (
            <VideoField
              key={slot}
              title={title}
              video={game.timer.videos[slot]}
              onVideo={(v) => setGame((g) => (g ? { ...g, timer: { ...g.timer, videos: { ...g.timer.videos, [slot]: v } } } : g))}
              onUpload={handleUploadVideo}
            />
          ))}
          <div className="space-y-2 rounded-sm border border-f1-line bg-zinc-50 p-3">
            <p className="f1-font-display text-sm font-bold text-f1-ink">รูปเฉลยรอบ AFTER (ไม่บังคับ)</p>
            <p className="text-xs text-f1-mute">โชว์คู่กับปุ่มจับเวลาตลอดรอบ AFTER ให้ผู้เล่นจัดตามรูป — ซ่อนตอนกด "เสร็จ"</p>
            <ImageInput
              label="รูป (ใส่ลิงก์หรืออัปโหลด)"
              image={game.timer.afterImage}
              onImage={(v) => setGame((g) => (g ? { ...g, timer: { ...g.timer, afterImage: v } } : g))}
              onUpload={handleUploadImage}
            />
          </div>
        </div>

        <div className="space-y-3 rounded-sm border-2 border-f1-line bg-white/90 p-4">
          <h2 className="f1-font-display text-sm font-bold text-f1-ink">Import / Export JSON</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" className="border-f1-line text-f1-ink" onClick={handleCopyJson}>
              คัดลอก
            </Button>
            <Button variant="outline" size="sm" className="border-f1-line text-f1-ink" onClick={handleDownloadJson}>
              ดาวน์โหลดไฟล์
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="border-f1-line text-f1-ink"
              onClick={() => importFileRef.current?.click()}
            >
              อัปโหลดไฟล์
            </Button>
            <input
              ref={importFileRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => handleImportFile(e.target.files?.[0] ?? null)}
            />
          </div>
        </div>

        {status && <p className="text-sm text-zinc-700">{status}</p>}

        <div className="flex justify-end gap-2 border-t-2 border-f1-line pt-4">
          <Button variant="outline" className="border-f1-line text-f1-ink" onClick={() => navigate("/")}>
            ยกเลิก
          </Button>
          <Button
            disabled={saving}
            className="f1-font-display bg-f1-brand text-f1-on-brand hover:bg-f1-brand-dark"
            onClick={handleSave}
          >
            อัปโหลดแล้วไปเล่น
          </Button>
        </div>
      </main>
    </div>
  );
}
