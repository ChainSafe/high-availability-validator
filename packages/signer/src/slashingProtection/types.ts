export interface CheckAndSetResult {
  // true: this call wrote a new entry (compare-and-swap succeeded)
  // false: an identical entry already existed
  wrote: boolean;
}

export enum AttestedStatus {
  no = 0,
  yes = 1,
  /** Epoch is below the record's window */
  unknown = 2,
}
