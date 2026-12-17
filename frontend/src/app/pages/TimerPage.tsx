import { useEffect, useRef, useState } from "react";
import { Camera, Check, CircleCheck, CircleX, Loader2, Play, RotateCcw, Square, Timer, TrendingDown, TrendingUp } from "lucide-react";
import { Confetti } from "../components/Confetti";
import { F1Header } from "../components/F1Header";
import { QuestionVideo } from "../components/QuestionVideo";
import { Button } from "../components/ui/button";
import { cn } from "../components/ui/utils";
import type { TimerSettings, TimerVideoSlot } from "../types/theme";
import { emptyTimer, getGame } from "../utils/gameStore";
import { isLiteMode } from "../utils/liteMode";
import { forwardKeys, isEmbedded, listenPortal, sendResult, type PortalAck } from "../utils/portalBridge";
import { PORTAL_BOTTOM_GAP } from "./PlayPage";

// เกมจับเวลา 5S BEFORE / AFTER (/timed) — เกมที่ 2 ของจอ Station (Korn 2026-12-07)
// ต่อรอบ: VDO สอน → กดเริ่ม → ทำกิจกรรมที่สถานีจริง → กด "เสร็จ" (หยุดเวลา) → สั่งกล้องถ่ายรูปตรวจผ่าน GPIO
//   OK → VDO OK → รอบถัดไป · NG / ไม่ตอบ / ผิดปกติ → VDO NG → นาฬิการอบนั้นเดินต่อจากเวลาเดิมทันที (แก้งานแล้วกด "เสร็จ" ใหม่)
//   ช่วงนับ 3 2 1 / ถ่ายรูปตรวจ / VDO NG ไม่นับเวลา
//   bypass แยกรอบ (ตั้งใน editor): pass = ผลที่ถือว่าผ่าน (ยังถ่ายรูปและแสดงผลจริง) · skipCamera = ไม่ใช้กล้อง กด "เสร็จ" แล้วผ่านเลย
// ครบ 2 รอบ → VDO สรุป → ส่ง portal เป็น pass · score = % ที่เร็วขึ้น (0–100)
// ขากล้อง/active level/timeout ใช้ค่าที่ตั้งในหน้า /gpio (POST /api/gpio/inspect อ่าน gpio_config เอง)

type Round = "before" | "after";
type PortalStatus = "idle" | "sending" | "sent" | "error";
// ERROR = เรียก API ไม่สำเร็จ (GPIO เปิดไม่ได้ / กำลังตรวจอยู่ / เน็ตหลุด) ไม่ใช่ผลจากกล้อง
// SKIP = รอบนี้ตั้งไม่ใช้กล้อง (bypass) — ไม่ได้ถ่ายรูป
type CheckResult = "OK" | "NG" | "TIMEOUT" | "BOTH" | "STUCK" | "ERROR" | "SKIP";
type CameraCheck = { result: CheckResult; ms?: number; detail?: string };
type Stage =
  | { kind: "loading" }
  | { kind: "intro"; round: Round }
  | { kind: "ready"; round: Round }
  | { kind: "countdown"; round: Round; n: number }
  | { kind: "running"; round: Round; resumed?: boolean } // resumed = เดินต่อหลังกล้องตรวจไม่ผ่าน
  | { kind: "handsOff"; round: Round; ms: number; n: number }
  | { kind: "inspecting"; round: Round; ms: number }
  | { kind: "result"; round: Round; ms: number; check: CameraCheck; passed: boolean }
  | { kind: "summary"; videoDone: boolean };

const ACK_TIMEOUT_MS = 10_000;
// อัปเดตตัวเลขทุก 0.1 วิ (ไม่ใช้ requestAnimationFrame — เบากว่าบน Pi 4) เวลาจริงคิดจาก performance.now()
const TICK_MS = 100;
// กดเริ่มจับเวลา → นับถอยหลัง 3 2 1 (ทีละ 1 วิ) แล้วนาฬิกาค่อยเดิน ให้ผู้เล่นเตรียมตัวที่สถานี
// กด "เสร็จ" (เวลาหยุดแล้ว) → นับ 3 2 1 อีกรอบให้เอามือออกจากงานก่อนสั่งกล้องถ่าย ไม่งั้นมือบัง
const COUNTDOWN_FROM = 3;
const COUNTDOWN_STEP_MS = 1000;
// ไม่มี VDO ผล OK/NG → โชว์ป้ายผลไว้เท่านี้แล้วไปต่อเอง
const RESULT_SHOW_MS = 2500;
// timeout ของกล้องตั้งได้ถึง 60 วิ (gpio.js) + เผื่อรอขาเคลียร์
const INSPECT_FETCH_MS = 70_000;
const API = `${import.meta.env.BASE_URL}api`;

const ROUNDS: { id: Round; label: string; sub: string }[] = [
  { id: "before", label: "BEFORE", sub: "ก่อนทำ 5S" },
  { id: "after", label: "AFTER", sub: "หลังทำ 5S" },
];
const LABEL: Record<Round, string> = { before: "BEFORE", after: "AFTER" };
const INTRO_SLOT: Record<Round, TimerVideoSlot> = { before: "beforeIntro", after: "afterIntro" };
const OK_SLOT: Record<Round, TimerVideoSlot> = { before: "okBefore", after: "okAfter" };
const NG_SLOT: Record<Round, TimerVideoSlot> = { before: "ngBefore", after: "ngAfter" };
const CHECK_TEXT: Record<CheckResult, string> = {
  OK: "OK",
  NG: "NG",
  TIMEOUT: "กล้องไม่ตอบ (หมดเวลา)",
  BOTH: "ผิดปกติ (OK และ NG พร้อมกัน)",
  STUCK: "ผิดปกติ (สัญญาณค้าง)",
  ERROR: "ตรวจไม่ได้",
  SKIP: "ไม่ได้ใช้กล้อง",
};

// 83400 → "01:23.4"
function formatMs(ms: number): string {
  const tenths = Math.floor(ms / 100);
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths % 10}`;
}

async function inspectCamera(): Promise<CameraCheck> {
  const ctrl = new AbortController();
  const t = window.setTimeout(() => ctrl.abort(), INSPECT_FETCH_MS);
  try {
    const res = await fetch(`${API}/gpio/inspect`, { method: "POST", signal: ctrl.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { result: "ERROR", detail: typeof body?.error === "string" ? body.error : `server ตอบ ${res.status}` };
    const result = ["OK", "NG", "TIMEOUT", "BOTH", "STUCK"].includes(body?.result) ? (body.result as CheckResult) : "ERROR";
    return { result, ms: typeof body?.ms === "number" ? body.ms : undefined, detail: typeof body?.detail === "string" ? body.detail : undefined };
  } catch {
    return { result: "ERROR", detail: "เชื่อมต่อ server ไม่ได้" };
  } finally {
    window.clearTimeout(t);
  }
}

function CheckBadge({ check, large }: { check: CameraCheck; large?: boolean }) {
  const ok = check.result === "OK" || check.result === "SKIP";
  return (
    <span
      className={cn(
        "f1-font-display inline-flex items-center gap-1.5 rounded-full font-black text-white",
        large ? "px-6 py-2 text-4xl lg:gap-3 lg:px-10 lg:py-3 lg:text-7xl" : "px-3 py-0.5 text-base lg:px-4 lg:py-1 lg:text-2xl",
        ok ? "bg-[#15803D]" : "bg-f1-wrong",
      )}
    >
      {ok ? <CircleCheck className={large ? "size-9 lg:size-16" : "size-4 lg:size-6"} /> : <CircleX className={large ? "size-9 lg:size-16" : "size-4 lg:size-6"} />}
      {CHECK_TEXT[check.result]}
    </span>
  );
}

export function TimerPage() {
  const [settings, setSettings] = useState<TimerSettings | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "loading" });
  const [times, setTimes] = useState<Partial<Record<Round, number>>>({});
  // ผลกล้องของรอบที่ผ่านแล้ว
  const [checks, setChecks] = useState<Partial<Record<Round, CameraCheck>>>({});
  const startRef = useRef(0);
  const [now, setNow] = useState(0);
  const [portalStatus, setPortalStatus] = useState<PortalStatus>("idle");
  const [portalMsg, setPortalMsg] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const ackTimerRef = useRef<number | null>(null);
  const portalStatusRef = useRef<PortalStatus>("idle");
  portalStatusRef.current = portalStatus;
  // เพิ่มทุกครั้งที่เปลี่ยนรอบ/เริ่มใหม่ — ผลกล้องที่กลับมาช้าของรอบเก่าจะถูกทิ้ง
  const tokenRef = useRef(0);
  const embedded = isEmbedded();

  // ขยายตามขนาดจอเหมือนหน้าเกม
  useEffect(() => {
    const root = document.documentElement;
    const lite = isLiteMode();
    root.classList.add("f1-play-scale");
    if (lite) root.classList.add("f1-lite");
    return () => root.classList.remove("f1-play-scale", "f1-lite", "f1-video-playing");
  }, []);

  // ค่าตั้ง (VDO + bypass) อยู่ใน JSON ชุดคำถาม — โหลดไม่ได้ก็ยังเล่นได้ แค่ไม่มี VDO และไม่ bypass
  useEffect(() => {
    let alive = true;
    getGame()
      .then((g) => g.timer)
      .catch(() => emptyTimer())
      .then((t) => {
        if (!alive) return;
        setSettings(t);
        // โหลดรูปเฉลยไว้ก่อน — เข้ารอบ AFTER แล้วรูปขึ้นทันที ไม่ค่อย ๆ โผล่
        if (t.afterImage) new Image().src = t.afterImage;
        setStage(t.videos.beforeIntro ? { kind: "intro", round: "before" } : { kind: "ready", round: "before" });
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    function handleAck(ack: PortalAck) {
      // ack ที่มาช้ากว่า timeout ยังนับ (จอบันทึกแล้ว)
      if (!pendingRef.current && portalStatusRef.current !== "error") return;
      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
      pendingRef.current = false;
      setPortalStatus(ack.ok ? "sent" : "error");
      setPortalMsg(ack.ok ? null : (ack.message ?? "จอบันทึกผลไม่สำเร็จ"));
    }
    const stopListen = listenPortal(handleAck);
    const stopKeys = forwardKeys();
    return () => {
      stopListen();
      stopKeys();
      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
    };
  }, []);

  const running = stage.kind === "running";
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(t);
  }, [running]);

  // นับถอยหลัง: ลดทีละ 1 · ครบแล้วเริ่มเดินนาฬิกา (เปลี่ยน stage กลางทาง → cleanup ยกเลิก timer เอง)
  useEffect(() => {
    if (stage.kind !== "countdown" && stage.kind !== "handsOff") return;
    const cur = stage;
    const t = window.setTimeout(() => {
      if (cur.n > 1) setStage({ ...cur, n: cur.n - 1 });
      else if (cur.kind === "countdown") start(cur.round);
      else runInspect(cur.round, cur.ms);
    }, COUNTDOWN_STEP_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  const videos = settings?.videos ?? {};
  const bypass = settings?.bypass ?? emptyTimer().bypass;
  const before = times.before;
  const after = times.after;
  const done = before !== undefined && after !== undefined;
  const diff = done ? before - after : 0; // บวก = เร็วขึ้น
  const pct = done && before > 0 ? Math.round((100 * diff) / before) : 0;
  const score = Math.min(100, Math.max(0, pct));
  const summaryShown = stage.kind === "summary" && stage.videoDone;

  function report() {
    if (!embedded || pendingRef.current) return;
    pendingRef.current = true;
    setPortalStatus("sending");
    setPortalMsg(null);
    sendResult("pass", score);
    ackTimerRef.current = window.setTimeout(() => {
      pendingRef.current = false;
      setPortalStatus("error");
      setPortalMsg("ยังไม่ได้รับการยืนยันจากจอ");
    }, ACK_TIMEOUT_MS);
  }

  // ครบ 2 รอบ + ดู VDO สรุปจบ → ส่งผลครั้งเดียว (ส่งหลัง VDO — จอไปต่อทันทีที่ได้ผล VDO จะโดนตัด)
  useEffect(() => {
    if (summaryShown && portalStatusRef.current === "idle") report();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryShown]);

  // ผลกล้องที่ไม่มี VDO ให้เล่น → โชว์ป้ายแป๊บนึงแล้วไปต่อเอง (ERROR ที่ไม่ได้ bypass รอผู้เล่นกดเอง)
  // ตรวจไม่ได้ (ERROR) และไม่ได้ bypass → ไม่ใช่ผลจากกล้อง: ไม่เล่น VDO NG ไม่บังคับจับใหม่ รอกด "ตรวจใหม่"
  const waitRetryInspect = stage.kind === "result" && !stage.passed && stage.check.result === "ERROR";
  const resultVideo = stage.kind === "result" && !waitRetryInspect ? videos[(stage.passed ? OK_SLOT : NG_SLOT)[stage.round]] : undefined;
  const resultAutoNext = stage.kind === "result" && !waitRetryInspect && !resultVideo;
  useEffect(() => {
    if (!resultAutoNext) return;
    const t = window.setTimeout(afterResult, RESULT_SHOW_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultAutoNext, stage]);

  function readyOrIntro(round: Round): Stage {
    return videos[INTRO_SLOT[round]] ? { kind: "intro", round } : { kind: "ready", round };
  }

  function start(round: Round) {
    tokenRef.current++;
    const t = performance.now();
    startRef.current = t;
    setNow(t);
    setStage({ kind: "running", round });
  }

  // กล้องตรวจไม่ผ่าน → นาฬิกาเดินต่อจากเวลาที่หยุดไว้ (ไม่นับ 3 2 1 ไม่ต้องกดเริ่ม)
  function resume(round: Round, ms: number) {
    tokenRef.current++;
    const t = performance.now();
    startRef.current = t - ms;
    setNow(t);
    setStage({ kind: "running", round, resumed: true });
  }

  async function runInspect(round: Round, ms: number) {
    const token = ++tokenRef.current;
    setStage({ kind: "inspecting", round, ms });
    const check = await inspectCamera();
    if (token !== tokenRef.current) return;
    setStage({ kind: "result", round, ms, check, passed: check.result === "OK" || (bypass[round].pass as string[]).includes(check.result) });
  }

  function stop() {
    if (stage.kind !== "running") return;
    const ms = performance.now() - startRef.current;
    // รอบนี้ตั้งไม่ใช้กล้อง → ผ่านเลย (ไม่ต้องเอามือออก ไม่ถ่ายรูป)
    if (bypass[stage.round].skipCamera) {
      tokenRef.current++;
      setStage({ kind: "result", round: stage.round, ms, check: { result: "SKIP" }, passed: true });
      return;
    }
    handsOff(stage.round, ms);
  }

  // นับ 3 2 1 ให้เอามือออกก่อนถ่าย (ทั้งหลังกด "เสร็จ" และตอนกด "ตรวจใหม่")
  function handsOff(round: Round, ms: number) {
    tokenRef.current++;
    setStage({ kind: "handsOff", round, ms, n: COUNTDOWN_FROM });
  }

  // จบช่วงแสดงผลกล้อง (VDO จบ หรือครบเวลาโชว์ป้าย)
  function afterResult() {
    if (stage.kind !== "result") return;
    const { round, ms, check, passed } = stage;
    if (!passed) {
      // ไม่ผ่าน → นาฬิการอบเดิมเดินต่อ ให้แก้งานแล้วกด "เสร็จ" ใหม่
      resume(round, ms);
      return;
    }
    setTimes((prev) => ({ ...prev, [round]: ms }));
    setChecks((prev) => ({ ...prev, [round]: check }));
    if (round === "before") {
      setStage(readyOrIntro("after"));
    } else {
      const faster = before !== undefined && before - ms > 0;
      setStage({ kind: "summary", videoDone: !videos[faster ? "summaryFaster" : "summarySlower"] });
    }
  }

  // ลบผลตั้งแต่รอบนี้เป็นต้นไป (จับรอบนี้ใหม่) — ไม่เล่น VDO สอนซ้ำ
  function redo(round: Round) {
    tokenRef.current++;
    setTimes((prev) => (round === "before" ? {} : { before: prev.before }));
    setChecks((prev) => (round === "before" ? {} : { before: prev.before }));
    setStage({ kind: "ready", round });
    // ผลที่ส่งไม่สำเร็จ → จับใหม่ครบแล้วส่งผลใหม่อัตโนมัติ
    if (!pendingRef.current) {
      setPortalStatus("idle");
      setPortalMsg(null);
    }
  }

  const resultSent = embedded && (portalStatus === "sending" || portalStatus === "sent");
  // แก้รอบที่จับแล้วได้เฉพาะตอนรอกดเริ่ม หรือดูสรุปอยู่ (ไม่ใช่ระหว่างจับ/ตรวจ/เล่น VDO) และยังไม่ได้ส่งผลขึ้นจอ
  const canRedo = (stage.kind === "ready" || summaryShown) && !resultSent;

  // VDO ที่กำลังเล่นเต็มจอ (ถ้ามี)
  let modal: { src: string; label: string; tone: "info" | "ok" | "bad"; hint: string; onDone: () => void } | null = null;
  if (stage.kind === "intro") {
    const round = stage.round;
    modal = {
      src: videos[INTRO_SLOT[round]]!,
      label: `${LABEL[round]} • ดูวิธีทำก่อนเริ่ม`,
      tone: "info",
      hint: "ดูจบแล้วจะขึ้นปุ่มเริ่มจับเวลา",
      onDone: () => setStage({ kind: "ready", round }),
    };
  } else if (stage.kind === "result" && resultVideo) {
    modal = {
      src: resultVideo,
      label: `${LABEL[stage.round]} • กล้องตรวจ: ${CHECK_TEXT[stage.check.result]}${stage.passed && stage.check.result !== "OK" && stage.check.result !== "SKIP" ? " (ข้ามผลกล้อง)" : ""}`,
      tone: stage.check.result === "OK" ? "ok" : "bad",
      hint: stage.passed ? "ดูจบแล้วไปต่อ" : `ดูจบแล้วนาฬิกา ${LABEL[stage.round]} เดินต่อ — แก้งานแล้วกด “เสร็จ” ใหม่`,
      onDone: afterResult,
    };
  } else if (stage.kind === "summary" && !stage.videoDone) {
    const slot: TimerVideoSlot = diff > 0 ? "summaryFaster" : "summarySlower";
    modal = {
      src: videos[slot]!,
      label: diff > 0 ? "สรุปผล • เร็วขึ้น" : "สรุปผล",
      tone: diff > 0 ? "ok" : "info",
      hint: "ดูจบแล้วแสดงผล",
      onDone: () => setStage({ kind: "summary", videoDone: true }),
    };
  }

  // โหลด VDO ที่น่าจะได้เล่นถัดไปไว้ก่อน (Chromium บน Pi ถอดรหัสด้วย CPU เริ่มเล่นช้า)
  const preloadSrc =
    stage.kind === "countdown" || stage.kind === "running" || stage.kind === "handsOff" || stage.kind === "inspecting"
      ? videos[OK_SLOT[stage.round]]
      : stage.kind === "ready" && stage.round === "before"
        ? videos.afterIntro
        : stage.kind === "ready" && stage.round === "after"
          ? videos.summaryFaster
          : undefined;

  const activeRound = "round" in stage ? stage.round : null;
  // รอบ AFTER (พร้อมเริ่ม → กด "เสร็จ") มีรูปเฉลย → แบ่งจอ 2 ฝั่ง: รูปซ้าย, การ์ด + ปุ่มขวา
  // ปุ่มขนาดเท่าเดิมชิดล่างคอลัมน์ขวา — "เริ่ม" กับ "เสร็จ" อยู่ที่เดียวกัน ไม่ต้องเลื่อนจอ รูปไม่ทับปุ่ม
  const afterImage = settings?.afterImage;
  const split =
    Boolean(afterImage) && activeRound === "after" && (stage.kind === "ready" || stage.kind === "countdown" || stage.kind === "running");
  const compact = summaryShown || split;
  const subtitle =
    stage.kind === "loading"
      ? "กำลังโหลด…"
      : stage.kind === "intro"
        ? `ดูวิธีทำรอบ ${LABEL[stage.round]}`
        : stage.kind === "ready"
          ? stage.round === "before"
            ? "รอบแรก: จับเวลาก่อนทำ 5S"
            : "รอบสอง: จัด 5S เรียบร้อยแล้ว จับเวลาอีกครั้ง"
          : stage.kind === "countdown"
            ? `เตรียมตัว — รอบ ${LABEL[stage.round]} กำลังจะเริ่ม`
            : stage.kind === "running"
            ? stage.resumed
              ? "กล้องตรวจไม่ผ่าน — นาฬิกาเดินต่อ แก้งานแล้วกด “เสร็จ”"
              : "ทำกิจกรรมให้เสร็จ แล้วกด “เสร็จ”"
            : stage.kind === "handsOff"
            ? "เอามือออกจากงาน — กำลังจะถ่ายรูปตรวจ"
            : stage.kind === "inspecting"
              ? "กำลังถ่ายรูปตรวจงาน…"
              : stage.kind === "result"
                ? stage.passed
                  ? "ผ่านการตรวจ"
                  : stage.check.result === "ERROR"
                    ? "ตรวจไม่ได้ — กดตรวจใหม่"
                    : "ตรวจไม่ผ่าน"
                : "จับเวลาครบ 2 รอบแล้ว";

  return (
    <div className={cn("f1-paper-bg flex h-dvh flex-col overflow-hidden", embedded && PORTAL_BOTTOM_GAP)}>
      <F1Header />
      {/* VDO เต็มจอ → ซ่อนหน้าข้างหลัง (ไม่ต้องวาด) ให้ Pi เหลือแรงถอดรหัส VDO */}
      <main className={cn("mx-auto flex min-h-0 w-full max-w-[120rem] flex-1 flex-col overflow-y-auto px-3 py-4 sm:px-6 lg:px-10", modal && "invisible")}>
        {/* my-auto แทน justify-center: เนื้อหาสูงเกินจอแล้วเลื่อนได้ ไม่โดนตัดด้านบน */}
        <div className={cn("flex w-full flex-col", split ? "gap-4 lg:min-h-0 lg:flex-1 lg:flex-row lg:gap-8" : "my-auto items-center")}>
          {split && (
            <figure key="after-image" className="f1-fade-in flex min-h-0 flex-col items-center gap-2 lg:min-w-0 lg:flex-1 lg:gap-3">
              <figcaption className="f1-font-display shrink-0 text-lg font-bold text-f1-ink lg:text-3xl">เฉลย — จัดให้เหมือนรูปนี้</figcaption>
              <img
                src={afterImage}
                alt="รูปเฉลยรอบ AFTER"
                draggable={false}
                className="pointer-events-none max-h-[40vh] min-h-0 w-full flex-1 rounded-2xl border-2 border-f1-line bg-white object-contain lg:max-h-none lg:rounded-3xl lg:border-4"
              />
            </figure>
          )}
          <div
            className={cn(
              "flex w-full flex-col",
              split ? "gap-4 lg:w-[34rem] lg:shrink-0 lg:gap-5" : ["items-center", summaryShown ? "gap-3 lg:gap-5" : "gap-4 lg:gap-8"],
            )}
          >
          <div className="f1-font-display shrink-0 text-center text-f1-ink">
            <h1 className={cn("text-2xl font-bold sm:text-4xl lg:text-6xl", split && "hidden")}>
              <Timer className="mr-2 inline size-7 align-[-0.12em] text-f1-brand-ink sm:size-10 lg:size-14" />
              5S จับเวลา <span className="text-f1-brand-ink">BEFORE / AFTER</span>
            </h1>
            {/* ตอนสรุปไม่ต้องมี (การ์ดสรุปบอกอยู่แล้ว) — เหลือที่ให้การ์ดสรุปไม่ล้นจอตอนฝังใน portal */}
            {!summaryShown && (
              <p
                className={cn(
                  "mt-1 text-base sm:text-xl lg:mt-3",
                  // จอแบ่งรูปเฉลย: ตัวเล็กลงและไม่เกิน 2 บรรทัด — ข้อความยาวไม่ดันปุ่มตกจอ
                  split ? "line-clamp-2 lg:text-2xl" : "lg:text-3xl",
                  stage.kind === "running" && stage.resumed ? "font-bold text-f1-wrong" : "text-f1-mute",
                )}
              >
                {subtitle}
              </p>
            )}
          </div>

          <div className={cn("grid w-full max-w-6xl shrink-0 grid-cols-1 gap-3", split ? "lg:gap-4" : "sm:grid-cols-2 lg:gap-8")}>
            {ROUNDS.map((r, i) => {
              const value =
                stage.kind === "running" && stage.round === r.id
                  ? now - startRef.current
                  : (stage.kind === "handsOff" || stage.kind === "inspecting" || stage.kind === "result") && stage.round === r.id
                    ? stage.ms
                    : times[r.id];
              const active = activeRound === r.id && stage.kind !== "summary";
              const check = stage.kind === "result" && stage.round === r.id ? stage.check : checks[r.id];
              return (
                <div key={r.id} className="f1-pop-in-spring" style={{ animationDelay: `${i * 100}ms` }}>
                  <div
                    className={cn(
                      "f1-font-display rounded-2xl border-2 bg-white p-4 text-center shadow-sm transition-colors duration-300 lg:rounded-3xl lg:border-4",
                      compact ? "lg:p-5" : "lg:p-8",
                      active ? "border-f1-brand ring-4 ring-f1-brand/30" : "border-f1-line",
                      value === undefined && !active && "opacity-60",
                    )}
                  >
                    <p className="text-xl font-black tracking-widest text-f1-ink sm:text-2xl lg:text-4xl">{r.label}</p>
                    {/* ป้ายผลกล้องอยู่บรรทัดเดียวกับคำอธิบาย — ไม่ให้การ์ดสูงขึ้นจนการ์ดสรุปล้นจอตอนฝังใน portal */}
                    <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-f1-mute lg:gap-x-3 lg:text-2xl">
                      {r.sub}
                      {check && <CheckBadge check={check} />}
                    </p>
                    <p
                      className={cn(
                        "f1-font-mono mt-2 font-bold tabular-nums leading-none lg:mt-4",
                        compact ? "text-4xl sm:text-5xl lg:text-7xl" : "text-5xl sm:text-6xl lg:text-8xl",
                        stage.kind === "running" && stage.round === r.id ? "text-f1-brand-ink" : value === undefined ? "text-zinc-300" : "text-f1-ink",
                      )}
                    >
                      {formatMs(value ?? 0)}
                    </p>
                    {/* จับรอบนี้ใหม่ได้ (กดพลาด) — จนกว่าจะส่งผลขึ้นจอแล้ว */}
                    {canRedo && times[r.id] !== undefined && (
                      <button
                        type="button"
                        onClick={() => redo(r.id)}
                        className="f1-press mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-f1-mute hover:bg-zinc-100 lg:mt-4 lg:text-xl"
                      >
                        <RotateCcw className="size-4 lg:size-6" /> จับ {r.label} ใหม่
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {stage.kind === "loading" && <Loader2 className="size-10 animate-spin text-f1-mute lg:size-16" />}

          {stage.kind === "running" && (
            <Button
              key="stop"
              className={cn(
                "f1-glow f1-press f1-pop-in-spring h-16 w-full max-w-xl shrink-0 bg-[#15803D] text-2xl font-bold text-white hover:bg-[#166534] lg:h-28 lg:rounded-2xl lg:text-5xl",
                split && "lg:mt-auto",
              )}
              onClick={stop}
            >
              <Square className="size-6 lg:size-12" fill="currentColor" /> เสร็จ
            </Button>
          )}

          {stage.kind === "ready" && (
            <Button
              key={`start-${stage.round}`}
              className={cn(
                "f1-glow f1-press f1-pop-in-spring h-16 w-full max-w-xl shrink-0 bg-f1-brand text-2xl font-bold text-f1-on-brand hover:bg-f1-brand-dark lg:h-28 lg:rounded-2xl lg:text-5xl",
                split && "lg:mt-auto",
              )}
              onClick={() => setStage({ kind: "countdown", round: stage.round, n: COUNTDOWN_FROM })}
            >
              <Play className="size-6 lg:size-12" fill="currentColor" /> เริ่มจับเวลา {LABEL[stage.round]}
            </Button>
          )}

          {stage.kind === "inspecting" && (
            <div className="f1-font-display f1-pop-in-spring flex w-full max-w-xl shrink-0 items-center justify-center gap-3 rounded-2xl border-2 border-f1-line bg-white p-5 text-2xl font-bold text-f1-ink lg:gap-5 lg:rounded-3xl lg:border-4 lg:p-8 lg:text-5xl">
              <Camera className="size-8 text-f1-brand-ink lg:size-14" />
              กำลังถ่ายรูปตรวจ…
              <Loader2 className="size-7 animate-spin text-f1-mute lg:size-12" />
            </div>
          )}

          {stage.kind === "result" && (
            <div className="f1-font-display f1-modal-pop flex w-full max-w-3xl shrink-0 flex-col items-center gap-3 rounded-2xl border-2 border-f1-line bg-white p-5 text-center lg:gap-5 lg:rounded-3xl lg:border-4 lg:p-8">
              <CheckBadge check={stage.check} large />
              {stage.check.detail && <p className="text-base text-f1-mute lg:text-2xl">{stage.check.detail}</p>}
              {stage.passed ? (
                <p className="text-lg font-bold text-f1-ok-ink lg:text-3xl">
                  {stage.check.result === "OK"
                    ? "ผ่านการตรวจ"
                    : stage.check.result === "SKIP"
                      ? "รอบนี้ไม่ใช้กล้อง — ผ่าน"
                      : "ข้ามผลกล้อง — ถือว่าผ่านรอบนี้"}
                </p>
              ) : stage.check.result === "ERROR" ? (
                // ตรวจไม่ได้ (ไม่ใช่ผลจากกล้อง) → ให้กดตรวจใหม่ ไม่ต้องจับเวลาใหม่
                <div className="flex flex-wrap justify-center gap-2 lg:gap-4">
                  <Button
                    className="f1-press h-12 bg-f1-brand px-6 text-lg text-f1-on-brand hover:bg-f1-brand-dark lg:h-16 lg:rounded-xl lg:px-10 lg:text-2xl"
                    onClick={() => handsOff(stage.round, stage.ms)}
                  >
                    <Camera className="lg:size-7" /> ตรวจใหม่
                  </Button>
                  <Button
                    variant="outline"
                    className="f1-press h-12 border-f1-line px-6 text-lg text-f1-ink lg:h-16 lg:rounded-xl lg:px-10 lg:text-2xl"
                    onClick={() => redo(stage.round)}
                  >
                    <RotateCcw className="lg:size-7" /> จับ {LABEL[stage.round]} ใหม่
                  </Button>
                </div>
              ) : (
                <p className="text-lg font-bold text-f1-wrong lg:text-3xl">นาฬิกา {LABEL[stage.round]} จะเดินต่อ — แก้งานแล้วกด “เสร็จ” ใหม่</p>
              )}
            </div>
          )}

          {summaryShown && (
            <div className="f1-font-display f1-modal-pop w-full max-w-5xl shrink-0 rounded-2xl border-4 border-f1-brand bg-white p-4 text-center text-f1-ink lg:rounded-3xl lg:border-8 lg:p-6">
              <p
                className={cn(
                  "f1-stamp flex flex-wrap items-center justify-center gap-x-2 text-3xl font-black sm:text-4xl lg:gap-x-4 lg:text-6xl",
                  diff > 0 ? "text-f1-ok-ink" : diff < 0 ? "text-f1-wrong" : "text-f1-ink",
                )}
              >
                {diff > 0 ? <TrendingDown className="size-8 lg:size-16" /> : diff < 0 ? <TrendingUp className="size-8 lg:size-16" /> : null}
                {diff > 0 ? "เร็วขึ้น" : diff < 0 ? "ช้าลง" : "เท่าเดิม"}{" "}
                {diff !== 0 && (
                  <span className="f1-font-mono tabular-nums">
                    {(Math.abs(diff) / 1000).toFixed(1)} วิ ({pct > 0 ? "-" : "+"}
                    {Math.abs(pct)}%)
                  </span>
                )}
              </p>
              <p className="f1-rise-in mt-1 text-base text-f1-mute [animation-delay:450ms] lg:mt-3 lg:text-2xl">
                {diff > 0 ? "5S ช่วยให้ทำงานได้เร็วขึ้น!" : "ลองจัด 5S ให้หาของง่ายขึ้นอีก"}
              </p>

              {embedded && portalStatus !== "idle" && (
                <div
                  className={cn(
                    "f1-rise-in mt-3 flex flex-wrap items-center justify-center gap-2 rounded-lg px-3 py-2 text-base lg:mt-5 lg:gap-3 lg:text-2xl",
                    portalStatus === "error" ? "bg-f1-bad-bg text-f1-bad" : "bg-zinc-100 text-f1-ink",
                  )}
                >
                  {portalStatus === "sending" && (
                    <>
                      <Loader2 className="size-4 animate-spin lg:size-7" /> กำลังส่งผลไปที่จอ…
                    </>
                  )}
                  {portalStatus === "sent" && (
                    <>
                      <Check className="f1-icon-pop size-4 lg:size-7" /> ส่งผลไปที่จอสำเร็จ — จอจะไปต่อเอง
                    </>
                  )}
                  {portalStatus === "error" && (
                    <>
                      <span>ส่งผลไม่สำเร็จ: {portalMsg}</span>
                      <Button size="sm" className="f1-press bg-f1-brand text-f1-on-brand hover:bg-f1-brand-dark lg:h-14 lg:px-6 lg:text-2xl" onClick={report}>
                        ส่งใหม่
                      </Button>
                    </>
                  )}
                </div>
              )}

              {!embedded && (
                <Button
                  className="f1-press f1-rise-in mt-4 h-12 bg-f1-brand px-6 text-lg text-f1-on-brand [animation-delay:700ms] hover:bg-f1-brand-dark lg:mt-6 lg:h-16 lg:rounded-xl lg:px-10 lg:text-2xl"
                  onClick={() => {
                    redo("before");
                    if (videos.beforeIntro) setStage({ kind: "intro", round: "before" });
                  }}
                >
                  <RotateCcw className="lg:size-7" /> เริ่มใหม่
                </Button>
              )}
            </div>
          )}
          </div>
        </div>
      </main>
      {summaryShown && diff > 0 && <Confetti />}

      {(stage.kind === "countdown" || stage.kind === "handsOff") && (
        // นับถอยหลังเต็มจอ ตัวเลขใหญ่ให้เห็นจากสถานี · key={n} ให้ animation เด้งใหม่ทุกเลข
        // (key ของกล่องแยกตาม kind → นับก่อนเริ่มกับนับก่อนถ่ายเฟดเข้าใหม่แต่ละครั้ง)
        <div
          className={cn(
            "f1-fade-in fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/90 lg:gap-8",
            embedded && PORTAL_BOTTOM_GAP,
          )}
          role="dialog"
          aria-modal="true"
          aria-live="assertive"
          key={stage.kind}
        >
          <p className="f1-font-display text-center text-2xl font-bold tracking-widest text-white/80 lg:text-5xl">
            {LABEL[stage.round]} • {stage.kind === "countdown" ? "เตรียมตัว" : "เตรียมตรวจคำตอบ"}
          </p>
          {stage.kind === "handsOff" && (
            <p className="f1-font-display flex items-center gap-3 text-center text-3xl font-black text-white lg:gap-5 lg:text-6xl">
              <Camera className="size-8 lg:size-16" /> เอามือออกจากงาน
            </p>
          )}
          <p
            key={stage.n}
            className="f1-font-display f1-pop-in-spring text-[10rem] leading-none font-black text-white tabular-nums lg:text-[22rem]"
          >
            {stage.n}
          </p>
        </div>
      )}

      {modal && (
        // VDO เต็มจอ · ฝังใน portal → เว้นขอบล่างให้ปุ่มของ portal (แยก px/pt กับ pb — ถ้าใช้ lg:p-4 จะทับ PORTAL_BOTTOM_GAP)
        <div
          className={cn(
            "fixed inset-0 z-50 flex flex-col gap-2 bg-black px-2 pt-2 lg:gap-4 lg:px-4 lg:pt-4",
            embedded ? PORTAL_BOTTOM_GAP : "pb-2 lg:pb-4",
          )}
          role="dialog"
          aria-modal="true"
          aria-label={`VDO ${modal.label}`}
        >
          <div className="f1-font-display flex shrink-0 items-center justify-center px-2 text-center">
            <span
              className={cn(
                "rounded-full px-4 py-0.5 text-lg font-bold text-white sm:text-2xl lg:px-6 lg:py-1 lg:text-4xl",
                modal.tone === "ok" ? "bg-[#15803D]" : modal.tone === "bad" ? "bg-f1-wrong" : "bg-white/15",
              )}
            >
              {modal.label}
            </span>
          </div>
          <div
            className={cn(
              "flex min-h-0 flex-1 overflow-hidden rounded-lg lg:rounded-2xl",
              modal.tone === "ok" && "ring-2 ring-[#15803D] lg:ring-4",
              modal.tone === "bad" && "ring-2 ring-f1-wrong lg:ring-4",
            )}
          >
            {/* key = src + stage: VDO เดิมที่ต้องเล่นซ้ำ (NG สองครั้งติด) เริ่มใหม่ทุกครั้ง */}
            <QuestionVideo key={`${modal.src}-${stage.kind}-${tokenRef.current}`} src={modal.src} hint={modal.hint} onDone={modal.onDone} />
          </div>
        </div>
      )}
      {!modal && preloadSrc && <video src={preloadSrc} preload="auto" muted hidden />}
    </div>
  );
}
