import { useEffect, useRef, useState } from "react";
import { Loader2, Play } from "lucide-react";

// VDO ไม่ขยับเลยนานเท่านี้ (โหลดไม่ขึ้น/ค้างกลางทาง) = ข้ามไป ไม่ให้เกมค้าง
const VIDEO_STALL_S = 15;

// ระหว่าง VDO กำลังเล่น หยุดแอนิเมชันที่วนไม่หยุด (html.f1-video-playing ใน f1.css) ให้ Pi ถอดรหัส VDO ได้เต็มที่
export function setVideoPlaying(on: boolean) {
  document.documentElement.classList.toggle("f1-video-playing", on);
}

// VDO เต็มจอ (VDO เฉลยของเกมตอบคำถาม / VDO ของเกมจับเวลา): เล่นอัตโนมัติ ไม่มีปุ่มควบคุม (ข้ามไม่ได้)
// จบ/โหลดไม่ได้/ค้าง → onDone ครั้งเดียว · ห้าม loop · browser บล็อกเล่นอัตโนมัติ → แสดงปุ่มให้แตะเล่น
export function QuestionVideo({ src, hint, onDone }: { src: string; hint: string; onDone: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  // ยังไม่ได้ภาพแรก → ขึ้น "กำลังโหลด VDO" แทนจอดำเปล่า (Chromium บน Pi ถอดรหัสด้วย CPU เริ่มเล่นใช้เวลาสักพัก)
  const [ready, setReady] = useState(false);
  const blockedRef = useRef(false);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  function finish() {
    if (doneRef.current) return;
    doneRef.current = true;
    onDoneRef.current();
  }

  function setBlockedBoth(v: boolean) {
    blockedRef.current = v;
    setBlocked(v);
  }

  function tryPlay() {
    const v = ref.current;
    if (!v) return;
    setBlockedBoth(false);
    v.play().catch((e: unknown) => {
      // error อื่น (ไฟล์เสีย/โหลดไม่ได้) จะมา onError ของ <video> เอง
      if (e instanceof DOMException && e.name === "NotAllowedError") setBlockedBoth(true);
    });
  }

  // หยุดแอนิเมชันที่วนไม่หยุดตั้งแต่หน้าต่าง VDO ขึ้น (ไม่รอภาพแรก — ช่วงเริ่มถอดรหัสคือช่วงที่ Pi หนักสุด)
  // ถอดหน้าต่าง VDO ออก → แอนิเมชันกลับมาเล่นต่อ
  useEffect(() => {
    setVideoPlaying(true);
    return () => setVideoPlaying(false);
  }, []);

  useEffect(() => {
    tryPlay();
    // เฝ้าดูว่าเวลาใน VDO ขยับไหม — ไม่ขยับนาน = โหลดไม่ขึ้นหรือค้าง (ยกเว้นตอนรอแตะเล่น)
    let last = -1;
    let still = 0;
    const watch = window.setInterval(() => {
      const v = ref.current;
      if (!v || blockedRef.current) {
        still = 0;
        return;
      }
      if (v.currentTime !== last) {
        last = v.currentTime;
        still = 0;
      } else if (++still >= VIDEO_STALL_S) {
        finish();
      }
    }, 1000);
    return () => window.clearInterval(watch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-black">
      <video
        ref={ref}
        src={src}
        playsInline
        preload="auto"
        disablePictureInPicture
        controlsList="nodownload noplaybackrate noremoteplayback"
        onContextMenu={(e) => e.preventDefault()}
        onPlaying={() => setReady(true)}
        onEnded={finish}
        onError={finish}
        className="h-full max-h-full w-full object-contain"
      />
      {!ready && !blocked && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-base font-medium text-white/80 lg:text-2xl" role="status">
          <Loader2 className="f1-video-spin size-8 animate-spin lg:size-12" /> กำลังโหลด VDO…
        </div>
      )}
      {blocked && (
        <button
          type="button"
          onClick={tryPlay}
          className="f1-font-display f1-press absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-lg font-bold text-white lg:text-3xl"
        >
          <span className="f1-glow flex size-16 items-center justify-center rounded-full bg-f1-brand-bright text-f1-ink shadow-lg lg:size-24">
            <Play className="size-8 translate-x-0.5 lg:size-12" fill="currentColor" />
          </span>
          แตะเพื่อเล่น VDO
        </button>
      )}
      <p className="f1-font-display pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white lg:text-lg">
        {hint}
      </p>
    </div>
  );
}
