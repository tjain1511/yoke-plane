import type { SessionEvent } from '@yoke/contracts';
import { act } from '@testing-library/react';
import type { EventStream } from '../services.tsx';

/** An EventSource that does what the test says. */
export class FakeEventStream extends EventTarget implements EventStream {
  readyState = 0;
  readonly url: string;
  #seq = 0;

  constructor(url: string) {
    super();
    this.url = url;
  }

  close() {
    this.readyState = 2;
  }

  open() {
    act(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }

  /** As the API sends it: the type in the `event:` field, the sequence number in `id:`. */
  send(...events: SessionEvent[]) {
    act(() => {
      for (const event of events) {
        const { type, ...rest } = event;
        // The events in a snapshot have been counted already.
        const covered = event.type === 'snapshot' ? (event.timeline.at(-1)?.seq ?? 0) : 0;
        this.#seq = Math.max(this.#seq + 1, covered);
        this.dispatchEvent(
          new MessageEvent(type, { data: JSON.stringify(rest), lastEventId: String(this.#seq) }),
        );
      }
    });
  }

  /** `final`: the browser gives up, as it does after an error response. */
  fail({ final }: { final: boolean }) {
    act(() => {
      this.readyState = final ? 2 : 0;
      this.dispatchEvent(new Event('error'));
    });
  }
}
