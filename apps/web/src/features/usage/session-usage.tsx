import type { Session, SessionUsage, TokenUsage } from '@yoke/contracts';
import { errorMessage } from '../../api/api-error.ts';
import { useSessionUsage } from '../../api/governance-queries.ts';
import { useHarnessModels } from '../../api/queries.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { modelLabel, reportedEffort, withEffort } from '../models/models.ts';
import { formatCount, formatUsd, partialText, tokensIn } from './amounts.ts';

/** What the turns of a session used so far. Not there before the first one reported it. */
export function SessionUsageSection({
  org,
  session,
  isBusy,
}: {
  org: string;
  session: Session;
  isBusy: boolean;
}) {
  const usage = useSessionUsage(org, session.id, isBusy);
  const catalogue = useHarnessModels(org, session.projectId).data?.items.find(
    ({ harness }) => harness === session.harness,
  );
  // Two efforts of one model have a row each.
  const nameOf = (model: string) =>
    withEffort(modelLabel(catalogue, model), reportedEffort(catalogue, model));
  if (usage.data ? usage.data.total.turns === 0 : !usage.isError) return null;
  return (
    <DetailsSection title="Usage">
      {usage.data ? (
        <Usage usage={usage.data} nameOf={nameOf} />
      ) : (
        <p className="text-muted-foreground">The tokens could not be loaded. {errorMessage(usage.error)}</p>
      )}
    </DetailsSection>
  );
}

function Usage({
  usage: { total, models },
  nameOf,
}: {
  usage: SessionUsage;
  nameOf: (model: string) => string;
}) {
  return (
    <div className="grid gap-4">
      <Amounts title="All turns" usage={total} />
      {models.length > 1 &&
        models.map((model) => (
          <Amounts
            key={model.key}
            title={model.label === null ? 'Model not named' : nameOf(model.label)}
            usage={model}
          />
        ))}
    </div>
  );
}

function Amounts({ title, usage }: { title: string; usage: TokenUsage }) {
  const { costMicros, listPriceMicros, unpricedTurns } = usage;
  const facts: [string, string][] = [
    ['Tokens in', formatCount(tokensIn(usage))],
    ['of them from the cache', formatCount(usage.cacheReadTokens)],
    ['Tokens out', formatCount(usage.outputTokens)],
    ...(costMicros > 0 ? [['Cost', formatUsd(costMicros)] satisfies [string, string]] : []),
    ...(listPriceMicros > 0
      ? [['At list price, not paid', formatUsd(listPriceMicros)] satisfies [string, string]]
      : []),
  ];
  return (
    <section className="grid gap-1.5">
      <h3 className="text-sm font-medium wrap-anywhere">{title}</h3>
      <dl className="grid gap-1 text-xs">
        {facts.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {unpricedTurns > 0 && (
        <p className="text-xs text-muted-foreground">
          {unpricedTurns === 1 ? '1 turn used' : `${String(unpricedTurns)} turns used`} a model without a
          price.
        </p>
      )}
      {usage.partialTurns > 0 && (
        <p className="text-xs text-muted-foreground">{partialText(usage.partialTurns)}</p>
      )}
    </section>
  );
}
