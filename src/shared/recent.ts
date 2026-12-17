// Fixed-size history. Snapshots are ordered from oldest to newest.
export class Recent<T> {
  private items: T[] = []
  private next = 0
  readonly capacity: number

  constructor(capacity: number) {
    this.capacity = capacity
  }

  push(value: T): void {
    this.items[this.next] = value
    this.next = (this.next + 1) % this.capacity
  }

  snapshot(): T[] {
    if (this.items.length < this.capacity || !this.next) return this.items.slice()
    return this.items.slice(this.next).concat(this.items.slice(0, this.next))
  }

  clear(): void {
    this.items = []
    this.next = 0
  }
}
