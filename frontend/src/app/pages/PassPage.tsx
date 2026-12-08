import { useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "../components/ui/button";
import { forwardKeys, isEmbedded, listenPortal, sendResult, type PortalAck } from "../utils/portalBridge";

// /pass — หน้าเปล่า เข้ามาแล้วส่ง pass ให้จอทันที ไม่มีอะไรให้เล่น (Korn 2026-12-08)
// ใช้เป็นกิจกรรมคั่น/ตัวแทนใน playlist ของ Station
// ส่งตอนโหลดหน้า และส่งอีกครั้งเมื่อได้ activity-start (เผื่อข้อความแรกไปก่อนจอพร้อม — จอละข้อความซ้ำระหว่างรอ ack เอง)
// ไม่ได้ ack ใน 10 วิ → ส่งใหม่เอง · ได้ ok: false → แสดงข้อความ + ปุ่มส่งใหม่

const ACK_TIMEOUT_MS = 10_000;
type Status = "sending" | "sent" | "error";

export function PassPage() {
  const embedded = isEmbedded();
  const [status, setStatus] = useState<Status>("sending");
  const [message, setMessage] = useState<string | null>(null);
  const doneRef = useRef(false);
  const ackTimerRef = useRef<number | null>(null);

  function send() {
    if (!embedded || doneRef.current) return;
    setStatus("sending");
    setMessage(null);
    sendResult("pass", 100);
    if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
    ackTimerRef.current = window.setTimeout(send, ACK_TIMEOUT_MS);
  }

  useEffect(() => {
    function onAck(ack: PortalAck) {
      if (ack.result !== "pass") return;
      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
      if (ack.ok) {
        doneRef.current = true;
        setStatus("sent");
      } else {
        setStatus("error");
        setMessage(ack.message ?? "จอบันทึกผลไม่สำเร็จ");
      }
    }
    const stopListen = listenPortal(onAck, () => send());
    const stopKeys = forwardKeys();
    send();
    return () => {
      stopListen();
      stopKeys();
      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="f1-paper-bg flex h-dvh flex-col items-center justify-center gap-4 p-6 text-center text-f1-mute">
      {!embedded ? (
        <p className="text-lg">หน้านี้ส่งผล “ผ่าน” ให้จอ Station ทันทีเมื่อถูกฝังใน portal</p>
      ) : status === "sending" ? (
        <Loader2 className="size-8 animate-spin" />
      ) : status === "sent" ? (
        <p className="text-lg">ผ่าน — จอจะไปต่อเอง</p>
      ) : (
        <>
          <p className="text-lg font-bold text-f1-wrong">{message}</p>
          <Button className="f1-press bg-f1-brand text-f1-on-brand hover:bg-f1-brand-dark" onClick={send}>
            <RotateCcw /> ส่งใหม่
          </Button>
        </>
      )}
    </div>
  );
}
