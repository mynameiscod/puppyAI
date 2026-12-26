/**
 * Fields Puppy reads from each call in the CRM. A call needs a transcript or a recording link, or both.
 * The transcript or recording is used once for the review and then thrown away.
 */
export const CALL_FIELDS = [
  { id: 'id', label: 'Call ID', need: true, hint: 'Unique for each call' },
  { id: 'at', label: 'Call time', need: true, hint: 'When the call happened' },
  { id: 'transcript', label: 'Transcript', need: false, hint: 'The words of the call, if your CRM writes them. Then Puppy needs no recording' },
  { id: 'recording', label: 'Recording link', need: false, hint: 'A web link to the call\'s audio file. Puppy turns it into text when there is no transcript' },
  { id: 'leadId', label: 'Lead ID', need: false, hint: 'The lead the call was with: the same ID as in your leads' },
  { id: 'counselor', label: 'Counsellor', need: false, hint: 'Who made the call: the staff member\'s name only' },
  { id: 'seconds', label: 'Call length', need: false, hint: 'How long the call was, in seconds' },
] as const;
export type CallField = (typeof CALL_FIELDS)[number]['id'];
export type CallMapping = Record<CallField, string>;
export const EMPTY_CALL_MAPPING: CallMapping = { id: '', at: '', transcript: '', recording: '', leadId: '', counselor: '', seconds: '' };

/** Where the words of a call come from when the CRM gives both. */
export type CallSource = 'auto' | 'recording';
export const CALL_SOURCES: { id: CallSource; label: string; hint: string }[] = [
  { id: 'auto', label: 'The CRM\'s transcript, when there is one', hint: 'Cheaper: Claude reads the transcript your CRM wrote. Calls without one use the recording.' },
  { id: 'recording', label: 'Always the recording', hint: 'Puppy turns each recording into text with Sarvam. Choose this if the CRM\'s transcripts miss much of the Telugu.' },
];
/** Rupees a minute of call: Claude's review alone, and with Sarvam's speech to text first. */
export const REVIEW_RATE = { transcript: 0.8, recording: 1.45 };

/** What made the student or parent hesitate. A fixed list, so calls can be counted together. */
export const OBJECTIONS = [
  { id: 'fee', label: 'Fee or money' },
  { id: 'placement', label: 'Job or placement' },
  { id: 'timing', label: 'Timing or batch dates' },
  { id: 'location', label: 'Distance or location' },
  { id: 'mode', label: 'Online or classroom' },
  { id: 'course', label: 'Course fit or syllabus' },
  { id: 'eligibility', label: 'Eligibility or background' },
  { id: 'trust', label: 'Trust in the institute' },
  { id: 'family', label: 'Parents or family' },
  { id: 'competitor', label: 'Another institute' },
  { id: 'other', label: 'Something else' },
] as const;
export type Objection = (typeof OBJECTIONS)[number]['id'];

/** How the call ended. */
export const CALL_OUTCOMES = [
  { id: 'demo', label: 'Demo booked' },
  { id: 'visit', label: 'Will visit' },
  { id: 'joined', label: 'Joining or paying' },
  { id: 'callback', label: 'Call back later' },
  { id: 'thinking', label: 'Thinking about it' },
  { id: 'no', label: 'Not interested' },
  { id: 'wrong', label: 'Wrong person or not eligible' },
  { id: 'noTalk', label: 'No real conversation' },
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number]['id'];
/** Outcomes that move a lead forward. */
export const GOOD_OUTCOMES: CallOutcome[] = ['demo', 'visit', 'joined'];

/** What a good first call does. Each is yes, no, or not needed in that call. */
export const CALL_CHECKS = [
  { id: 'background', label: 'Asked about the student\'s background' },
  { id: 'course', label: 'Explained the course clearly' },
  { id: 'placement', label: 'Explained placement support honestly' },
  { id: 'fee', label: 'Answered the fee question clearly' },
  { id: 'objection', label: 'Answered each worry' },
  { id: 'demo', label: 'Offered a demo date' },
  { id: 'nextStep', label: 'Agreed a next step' },
  { id: 'language', label: 'Spoke the student\'s language' },
] as const;
export type CallCheck = (typeof CALL_CHECKS)[number]['id'];
export type CheckAnswer = 'yes' | 'no' | 'na';

/** The owner's settings for call recordings, and where things stand. */
export interface CallsSetupDto {
  url: string; recordsPath: string; mapping: CallMapping; source: CallSource;
  /** Most minutes of audio Puppy analyses in a calendar month, to cap the cost. */
  monthlyMinutes: number;
  /** Shorter calls are skipped: they are usually no answer or a wrong number. */
  minSeconds: number;
  /** The Sarvam and Anthropic keys are on the Setup page, set by whoever runs Puppy. */
  speechReady: boolean; aiReady: boolean;
  lastReadAt: string | null; lastError: string | null;
  counts: { waiting: number; sent: number; done: number; skipped: number; failed: number };
  minutesThisMonth: number;
}

export interface CallRowDto {
  at: string; counselor: string; seconds: number | null; outcome: CallOutcome; score: number;
  summary: string; tip: string; objections: { id: Objection; note: string; handled: boolean }[];
}

export interface CallsDto {
  setup: { connected: boolean; speechReady: boolean; aiReady: boolean };
  /** The days the numbers cover. */
  from: string; to: string;
  calls: number; minutes: number;
  /** Rupees spent on turning speech into text and on Claude's reading, in these days. */
  cost: number;
  /** How many calls are waiting to be analysed, and how many could not be. */
  waiting: number; failed: number;
  outcomes: { id: CallOutcome; calls: number }[];
  /** Calls that raised each worry, and how many of those the counsellor answered well. */
  objections: { id: Objection; calls: number; handled: number }[];
  /** For each check: calls where it was done, and calls where it was needed. */
  checks: { id: CallCheck; yes: number; needed: number }[];
  counselors: { name: string; calls: number; score: number; good: number; weakest: CallCheck | null; tip: string }[];
  recent: CallRowDto[];
}
