/** A usage error: the CLIs exit 2 on any RangeError, as click does for BadParameter. */
export class BadParameter extends RangeError {
  constructor(
    message: string,
    readonly paramHint: string | null = null,
  ) {
    super(message);
    this.name = "BadParameter";
  }

  render(): string {
    return this.paramHint
      ? `Error: Invalid value for ${this.paramHint}: ${this.message}`
      : `Error: Invalid value: ${this.message}`;
  }
}
