import { AlertTriangle } from 'lucide-react';

import { formatNumber } from '../../../shared/lib/format';
import type { PortalQuoteOptions } from '../api/portal-api';

/** Shown with the price when a part is too big for the printer in one piece. */
export function OversizeNotice({ printer }: { printer: PortalQuoteOptions['printer'] }) {
  const volume = printer?.build_volume_mm;
  const sides = volume ? [volume.x, volume.y, volume.z] : [];
  const size =
    sides.length > 0 && sides.every((side) => side !== null)
      ? ` (${sides.map((side) => formatNumber(side)).join(' × ')} mm)`
      : '';
  return (
    <div
      role="status"
      className="mt-3 flex gap-2.5 rounded-xl border border-warning/25 bg-warning-soft px-4 py-3 text-sm text-foreground"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <span>
        This part is bigger than our printer's build plate{size}. The price is for printing it
        whole, but it may need to be split into pieces, which could change the price.
      </span>
    </div>
  );
}
