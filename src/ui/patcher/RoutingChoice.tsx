import { type EffectiveDomain, type NodeShape, type PatchNode, effectiveParamKey } from '@core'
import { effectiveValueOf, useStatusStore } from '@state'
import { choiceParam, routingChoice } from './power-look'
import styles from './Patcher.module.css'

/** Which watched owner's graph a card is in, so the status can speak for it. */
export interface Watched {
  readonly owner: string
  readonly domain: EffectiveDomain
  /** Ahead of a card's id in the engine's flat graph: the open use's flat id and a slash inside a module's editor, none at the top level. */
  readonly prefix?: string
}

/**
 * What a routing node has chosen (ADR-0008 rule 21), under its ports: the effective value where a wire moves the choice and its
 * owner is watched, else the stored one. The text is what the card selects, so it renders when the words change, not at every status.
 */
export const RoutingChoice = ({ node, shape, watched }: { node: PatchNode; shape: NodeShape; watched?: Watched }) => {
  const param = choiceParam(node)
  const key = param !== undefined && watched !== undefined ? effectiveParamKey(watched.domain, `${watched.prefix ?? ''}${node.id}`, param) : null
  const fallback = shape.params.find((spec) => spec.id === param)?.default ?? 0
  const text = useStatusStore((state) => routingChoice(node, key === null || watched === undefined ? undefined : effectiveValueOf(state.effective, watched.owner, key), fallback))
  return text === undefined ? null : (
    <div className={styles.choice} data-testid={`choice-${node.id}`}>
      {text}
    </div>
  )
}
