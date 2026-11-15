/** Which graph of an owner an effective value belongs to: the instrument's patch or the insert graph (a bus's and the master's are insert graphs). */
export type EffectiveDomain = 'patch' | 'fx'

/**
 * The key an effective value is reported under (`EngineStatus.effective`): the graph, the node's id in the flattened graph (a
 * module's inner node is `<use>/<inner>`, as `flatControlNodeId` has it) and the parameter. The engine builds it from its plan,
 * and a view works it out from a control target (`effectiveKeyOf`); both are this function.
 */
export const effectiveParamKey = (domain: EffectiveDomain, nodeId: string, paramId: string): string => JSON.stringify([domain, nodeId, paramId])
