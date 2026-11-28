// An expected command failure: print its message without a stack trace and exit non-zero.
export class UserError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UserError'
  }
}
