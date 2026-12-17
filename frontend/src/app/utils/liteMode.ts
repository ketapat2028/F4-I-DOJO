// โหมดเบา (html.f1-lite): เหลือแค่จางเข้าสั้น ๆ ไม่มีแฟลชเต็มจอ/confetti/เรืองแสง/เยลลี่ — ดู f1.css
// ?lite=1 บังคับเปิด · ?lite=0 บังคับปิด · ไม่ใส่ = เปิดเองเมื่อรันบน Raspberry Pi (Linux ARM) เพราะจอ Station
// วาดเฟรมช้า (วัดบน Pi ST4 2026-12: เฟรมห่าง 150–650 ms ตอน VDO เริ่ม) — PC ทั่วไปยังได้เอฟเฟกต์เต็ม
export function isLiteMode(): boolean {
  const q = new URLSearchParams(window.location.search).get("lite");
  if (q === "1") return true;
  if (q === "0") return false;
  const ua = `${navigator.userAgent} ${navigator.platform}`;
  return /Linux (aarch64|armv7l|armv8l|arm)/i.test(ua);
}
