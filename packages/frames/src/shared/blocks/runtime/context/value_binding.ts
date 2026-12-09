import { BehaviorSubject, type Observable, type Subscriber, type TeardownLogic } from 'rxjs';
import { SourceStream } from '../expressions/expression_source.ts';

/**
 * A context binding that holds one value set by its owner. Subscribers
 * receive the current value and each later change, and `evaluate()` returns
 * the current value.
 *
 * Readers cannot write the binding. It is not a `Subject`, so a context that
 * publishes it through `@expr/raw` holds it as a computed entry.
 */
export class ValueBinding<T> extends SourceStream<T> {
  private readonly subject: BehaviorSubject<T>;

  constructor(value: T) {
    super(subscribeToBinding);
    this.subject = new BehaviorSubject(value);
  }

  evaluate(): T {
    return this.subject.getValue();
  }

  /** Emits `value` to subscribers when it differs (`Object.is`) from the current value. */
  set(value: T): void {
    if (!Object.is(value, this.subject.getValue())) {
      this.subject.next(value);
    }
  }

  attach(subscriber: Subscriber<T>): TeardownLogic {
    return this.subject.subscribe(subscriber);
  }
}

function subscribeToBinding<T>(this: Observable<T>, subscriber: Subscriber<T>): TeardownLogic {
  return (this as ValueBinding<T>).attach(subscriber);
}
