/** Collects the doubts about one record. Each message is kept once, and the lowest confidence stated wins. */
export class Doubts {
  warnings: string[] = []
  constructor(public confidence = 1) {}
  /** An arrow, so it can be handed on as a callback. */
  add = (message: string, confidence = 1) => {
    if (!this.warnings.includes(message)) this.warnings.push(message)
    this.confidence = Math.min(this.confidence, confidence)
  }
  get fields(): { confidence?: number; warnings?: string[] } {
    return { ...(this.confidence < 1 ? { confidence: this.confidence } : {}), ...(this.warnings.length ? { warnings: this.warnings } : {}) }
  }
}
