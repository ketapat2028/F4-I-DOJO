export type PromptType = "text" | "image" | "mixed";

// ตัวเลือก 1 ตัวของคำถามแบบเลือกตอบ — ต้องมี correct = true พอดี 1 ตัวต่อข้อ
export interface AnswerOption {
  id: string;
  type: PromptType;
  text: string;
  image?: string;
  correct?: boolean;
}

export interface MatchPair {
  id: string;
  promptType: PromptType;
  promptText: string;
  promptImage?: string; // data URL หรือลิงก์ http(s)
  video?: string; // VDO ของข้อนี้ (ไม่บังคับ) เล่นจบก่อนถึงจะแสดงตัวเลือก
  answerVideo?: string; // VDO เฉลย (ไม่บังคับ) เล่นหลังตอบถูก จบแล้วค่อยไปข้อถัดไป
  // ตัวเลือก — อย่างน้อย 2 ตัว ถูกพอดี 1 ตัว
  answers: AnswerOption[];
}

export interface Theme {
  id: string;
  name: string;
  // เกมตอบคำถามไม่จำกัดเวลา ผ่านเสมอ — JSON เก่าที่ยังมี timeLimitSeconds / passPercent / jigsawTimeLimitSeconds / firstGame ถูกละไว้ตอนอ่าน
  brandColor?: string; // สีธีมหลัก (#rrggbb) — ไม่มี = ขาวดำ
  pairs: MatchPair[];
  timer: TimerSettings; // ค่าตั้งของเกมจับเวลา BEFORE/AFTER (/timed) — เก็บใน JSON ก้อนเดียวกับชุดคำถาม
  createdAt: number;
  updatedAt: number;
}

// ช่อง VDO ของเกมจับเวลา (/timed) — ไม่ใส่ = ข้ามช่วงนั้น
export type TimerVideoSlot =
  | "beforeIntro"
  | "afterIntro"
  | "okBefore"
  | "okAfter"
  | "ngBefore"
  | "ngAfter"
  | "summaryFaster"
  | "summarySlower";

export interface TimerSettings {
  // hardware ยังแยก OK/NG ไม่ได้ → ยังสั่งกล้องถ่ายและแสดงผลจริง แต่ผลไหนก็ถือว่าผ่านรอบนั้น
  bypassCamera: boolean;
  videos: Partial<Record<TimerVideoSlot, string>>;
  afterImage?: string; // รูปเฉลยที่โชว์ระหว่างรอบ AFTER (ตั้งแต่พร้อมเริ่มจนกด "เสร็จ") — ไม่ใส่ = ไม่โชว์
}
