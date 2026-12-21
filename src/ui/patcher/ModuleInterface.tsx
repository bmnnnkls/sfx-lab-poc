import {
  type ModuleBypassPair,
  type ModuleDefinition,
  type ModuleKnob,
  type ModulePort,
  addBypassPair,
  bypassRows,
  describeNode,
  isBypassPair,
  removeBypassPair,
  exposeKnob,
  exposePort,
  exposedKnobId,
  exposedPortId,
  hideKnob,
  hidePort,
  labelKnob,
  moduleControls,
  nodeTitles,
  labelPort,
  modulePairLatency,
} from '@core'
import { useProjectStore } from '@state'
import { useRef, useState } from 'react'
import { pairLatencyText } from './power-look'
import styles from './Patcher.module.css'

/** One checkbox row: tick to expose, and name it once exposed. */
const InterfaceRow = ({
  kind,
  label,
  defaultLabel,
  exposed,
  onToggle,
  onRename,
  testId,
}: {
  kind: string
  label: string
  defaultLabel: string
  exposed: ModulePort | ModuleKnob | undefined
  onToggle(on: boolean): void
  onRename(label: string): void
  testId: string
}) => (
  <div className={styles.interfaceRow}>
    <input
      type="checkbox"
      checked={exposed !== undefined}
      aria-label={`Show ${label} on the module`}
      data-testid={testId}
      onChange={(event) => onToggle(event.target.checked)}
    />
    {exposed ? (
      <input
        type="text"
        value={exposed.label}
        aria-label={`Name of ${label}`}
        onChange={(event) => onRename(event.target.value || defaultLabel)}
      />
    ) : (
      <span>
        {label} <span className={styles.interfaceKind}>{kind}</span>
      </span>
    )}
  </div>
)

/**
 * The bypass pairs of a module (ADR-0008 rule 14): what a use passes on while it is bypassed. The list is what `bypassPairs` works
 * from; one that does not hold (no path inside joins its ends, or its output is shared with another pairing) is listed as not
 * passing, so a use offers no *Bypass* for it. Each pair's latency is the delay a bypassed use puts on what it passes (the inner path's nodes
 * that declare one), worked out at `LATENCY_RATE`: the patcher does not know the audio device's rate.
 */
/** The rate a pair's latency is shown at: the usual device rate (the audio device's own is known only to the app layer). */
const LATENCY_RATE = 48000

const BypassPairs = ({ definition }: { definition: ModuleDefinition }) => {
  const modules = useProjectStore((state) => state.project.modules)
  const updateModule = useProjectStore((state) => state.updateModule)
  const rows = bypassRows(definition, modules)
  const [input, setInput] = useState('')
  const [output, setOutput] = useState('')
  const labelOf = (ports: readonly ModulePort[], id: string) => ports.find((port) => port.id === id)?.label ?? id
  // A choice that no longer exists (a port hidden meanwhile) falls back to the first one.
  const chosenInput = definition.inputs.some((port) => port.id === input) ? input : (definition.inputs[0]?.id ?? '')
  const outputs = definition.outputs.filter((port) => isBypassPair(definition, { input: chosenInput, output: port.id }, modules))
  const chosenOutput = outputs.some((port) => port.id === output) ? output : (outputs[0]?.id ?? '')
  const candidate: ModuleBypassPair = { input: chosenInput, output: chosenOutput }
  const listed = rows.some((row) => row.pair.input === candidate.input && row.pair.output === candidate.output)
  // Each click is an undo step of its own: a remove and an add within the merge window would undo as one under a shared key.
  const clicks = useRef(0)
  const change = (edit: (module: ModuleDefinition) => ModuleDefinition) => updateModule(definition.id, edit, `module-bypass:${definition.id}:${++clicks.current}`)
  return (
    <section data-testid="module-bypass" aria-label="Bypass pairs">
      <h4>Bypass</h4>
      <p className={styles.selectionHint}>
        A use that is bypassed passes each pair's input on to its output. Pair only what the module processes. Without a pair, a use can only be switched off.
      </p>
      <ul className={styles.pairList}>
        {rows.map(({ pair, isDefault, passing }) => {
          const latency = passing ? pairLatencyText(modulePairLatency(definition, modules, pair, LATENCY_RATE)) : undefined
          return (
          <li key={`${pair.input}>${pair.output}`} className={styles.pairRow} data-testid={`bypass-pair-${pair.input}-${pair.output}`} data-passing={passing}>
            <span>
              {labelOf(definition.inputs, pair.input)} → {labelOf(definition.outputs, pair.output)}
            </span>
            {isDefault && <em className={styles.interfaceKind}>default</em>}
            {latency !== undefined && (
              <em className={styles.interfaceKind} data-testid={`bypass-latency-${pair.input}-${pair.output}`}>
                {latency}
              </em>
            )}
            {!passing && (
              <em className={styles.interfaceKind} data-tooltip="Nothing inside the module joins the two, or another pairing shares this output's inner end: a use does not pass it.">
                not passing
              </em>
            )}
            <button aria-label={`Remove the pair ${labelOf(definition.inputs, pair.input)} to ${labelOf(definition.outputs, pair.output)}`} onClick={() => change((module) => removeBypassPair(module, pair, modules))}>
              Remove
            </button>
          </li>
          )
        })}
        {rows.length === 0 && <li className={styles.selectionHint}>No pair: a use can only be switched off.</li>}
      </ul>
      <div className={styles.pairRow}>
        <select aria-label="Pair input" value={chosenInput} onChange={(event) => setInput(event.target.value)}>
          {definition.inputs.map((port) => (
            <option key={port.id} value={port.id}>
              {port.label}
            </option>
          ))}
        </select>
        →
        <select aria-label="Pair output" value={chosenOutput} onChange={(event) => setOutput(event.target.value)}>
          {outputs.map((port) => (
            <option key={port.id} value={port.id}>
              {port.label}
            </option>
          ))}
        </select>
        <button disabled={chosenInput === '' || chosenOutput === '' || listed} onClick={() => change((module) => addBypassPair(module, candidate, modules))}>
          Add pair
        </button>
      </div>
    </section>
  )
}

/**
 * Chooses which inner ports and parameters a module shows on the outside. Every use of the module gets
 * the inputs, outputs and knobs ticked here.
 */
export const ModuleInterface = ({ definition }: { definition: ModuleDefinition }) => {
  const modules = useProjectStore((state) => state.project.modules)
  const updateModule = useProjectStore((state) => state.updateModule)
  const change = (edit: (module: ModuleDefinition) => ModuleDefinition, key: string) =>
    updateModule(definition.id, edit, `module-interface:${definition.id}:${key}`)

  const counts = new Map<string, number>()
  const controls = moduleControls(definition)
  const innerTitles = nodeTitles(definition.patch, modules)
  return (
    <aside className={styles.interface} aria-label="Module ports and knobs" data-testid="module-interface">
      <h4>Shown on the module</h4>
      <p className={styles.selectionHint} data-testid="module-controls">
        {controls.length === 0
          ? 'Control nodes inside the module are shown on the panel of the graph that uses it (none yet).'
          : `On the panel of the graph that uses it: ${controls.map(({ node }) => innerTitles.get(node.id)).join(', ')}. Each use keeps its own values; untick Show on panel on a control to leave it off.`}
      </p>
      <BypassPairs definition={definition} />
      {definition.patch.nodes.map((node) => {
        const shape = describeNode(node, modules)
        if (!shape) return null
        const index = (counts.get(shape.label) ?? 0) + 1
        counts.set(shape.label, index)
        const title = index > 1 ? `${shape.label} ${index}` : shape.label
        return (
          <div key={node.id} className={styles.interfaceNode} data-testid={`interface-${node.id}`}>
            <strong>{title}</strong>
            {shape.inputs.map((port) => {
              const ref = { node: node.id, port: port.id }
              const exposed = definition.inputs.find((candidate) => candidate.id === exposedPortId(ref))
              return (
                <InterfaceRow
                  key={`in-${port.id}`}
                  kind={port.param === undefined ? 'input' : 'socket'}
                  label={port.label}
                  defaultLabel={port.label}
                  exposed={exposed}
                  testId={`expose-in-${node.id}-${port.id}`}
                  onToggle={(on) =>
                    change((module) => (on ? exposePort(module, 'inputs', ref, port.label) : hidePort(module, 'inputs', exposedPortId(ref))), `in:${node.id}:${port.id}`)
                  }
                  onRename={(label) => change((module) => labelPort(module, 'inputs', exposedPortId(ref), label), `in-label:${node.id}:${port.id}`)}
                />
              )
            })}
            {shape.outputs.map((port) => {
              const ref = { node: node.id, port: port.id }
              const exposed = definition.outputs.find((candidate) => candidate.id === exposedPortId(ref))
              return (
                <InterfaceRow
                  key={`out-${port.id}`}
                  kind="output"
                  label={port.label}
                  defaultLabel={port.label}
                  exposed={exposed}
                  testId={`expose-out-${node.id}-${port.id}`}
                  onToggle={(on) =>
                    change((module) => (on ? exposePort(module, 'outputs', ref, port.label) : hidePort(module, 'outputs', exposedPortId(ref))), `out:${node.id}:${port.id}`)
                  }
                  onRename={(label) => change((module) => labelPort(module, 'outputs', exposedPortId(ref), label), `out-label:${node.id}:${port.id}`)}
                />
              )
            })}
            {shape.params.map((spec) => {
              const exposed = definition.knobs.find((candidate) => candidate.id === exposedKnobId(node.id, spec.id))
              return (
                <InterfaceRow
                  key={`knob-${spec.id}`}
                  kind="knob"
                  label={spec.label}
                  defaultLabel={spec.label}
                  exposed={exposed}
                  testId={`expose-knob-${node.id}-${spec.id}`}
                  onToggle={(on) =>
                    change(
                      (module) => (on ? exposeKnob(module, node.id, spec.id, spec.label) : hideKnob(module, exposedKnobId(node.id, spec.id))),
                      `knob:${node.id}:${spec.id}`,
                    )
                  }
                  onRename={(label) => change((module) => labelKnob(module, exposedKnobId(node.id, spec.id), label), `knob-label:${node.id}:${spec.id}`)}
                />
              )
            })}
          </div>
        )
      })}
      {definition.patch.nodes.length === 0 && <p className={styles.selectionHint}>Add nodes to the module first.</p>}
    </aside>
  )
}
