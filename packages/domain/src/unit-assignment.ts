// Distribuição das unidades do carrinho entre os grupos dos combos aplicados. Cada combo aplicado pede, em cada grupo, unidades de qualquer um dos produtos do
// grupo ("qualquer um destes"). A distribuição guardada é sempre a de maior valor (as
// unidades mais caras, o maior desconto para o cliente) e muda aos poucos:
// - pôr um combo: para cada grupo, o caminho que termina no produto com unidade livre mais
//   caro que se alcança. No caminho, um grupo cede uma unidade a outro e pega outro
//   produto, então só a unidade do fim entra em uso. Como o valor está só no produto, esse é
//   o caminho mais curto, e a distribuição continua a de maior valor (caminhos aumentantes
//   sucessivos, que mantêm a distribuição ótima a cada passo);
// - desfazer: volta exatamente ao estado de uma marca (registro das mudanças).
// Cada busca de caminho conta um passo, a medida de trabalho do motor: ao contrário do
// tempo, é sempre a mesma para o mesmo carrinho, no caixa e no servidor.

export interface AssignmentGroup {
  /** Unidades pedidas por aplicação do combo. */
  units: number;
  /** Produtos que servem, pelo índice na lista de produtos. */
  products: readonly number[];
}

export class UnitAssignment {
  /** Soma dos preços das unidades em uso. */
  value = 0;
  /** Buscas de caminho feitas até aqui. */
  steps = 0;

  private readonly prices: readonly number[];
  private readonly spare: Int32Array;
  private readonly slotUnits: Int32Array;
  private readonly slotStart: Int32Array;
  private readonly slotEnd: Int32Array;
  private readonly memberSlot: Int32Array;
  private readonly memberProduct: Int32Array;
  private readonly flow: Int32Array;
  private readonly productMembers: Int32Array[];
  private readonly patternSlots: number[][];
  /** Pares (alvo, quantidade): alvo ≥ 0 é a ligação grupo-produto; negativo, o produto. */
  private readonly log: number[] = [];
  private readonly seenProduct: Int32Array;
  private readonly seenSlot: Int32Array;
  private readonly productFrom: Int32Array;
  private readonly slotFrom: Int32Array;
  private readonly queue: Int32Array;
  private stamp = 0;

  /**
   * @param prices preço da unidade de cada produto, do mais caro ao mais barato: no empate
   *   de preço, o índice menor é o escolhido
   * @param units unidades de cada produto no carrinho
   * @param patterns grupos de cada combo
   */
  constructor(
    prices: readonly number[],
    units: readonly number[],
    patterns: readonly (readonly AssignmentGroup[])[],
  ) {
    this.prices = prices;
    this.spare = Int32Array.from(units);
    const groups = patterns.flat();
    this.slotUnits = new Int32Array(groups.length);
    this.slotStart = new Int32Array(groups.length);
    this.slotEnd = new Int32Array(groups.length);
    const members = groups.reduce((sum, group) => sum + group.products.length, 0);
    this.memberSlot = new Int32Array(members);
    this.memberProduct = new Int32Array(members);
    this.flow = new Int32Array(members);
    const byProduct: number[][] = prices.map(() => []);
    this.patternSlots = [];
    let slot = 0;
    let member = 0;
    for (const pattern of patterns) {
      const slots: number[] = [];
      for (const group of pattern) {
        this.slotUnits[slot] = group.units;
        this.slotStart[slot] = member;
        for (const product of group.products) {
          this.memberSlot[member] = slot;
          this.memberProduct[member] = product;
          byProduct[product]?.push(member);
          member += 1;
        }
        this.slotEnd[slot] = member;
        slots.push(slot);
        slot += 1;
      }
      this.patternSlots.push(slots);
    }
    this.productMembers = byProduct.map((list) => Int32Array.from(list));
    this.seenProduct = new Int32Array(prices.length);
    this.seenSlot = new Int32Array(groups.length);
    this.productFrom = new Int32Array(prices.length);
    this.slotFrom = new Int32Array(groups.length);
    this.queue = new Int32Array(groups.length);
  }

  /** Marca para voltar depois com `undo`. */
  mark(): number {
    return this.log.length;
  }

  /** Volta ao estado da marca. */
  undo(mark: number): void {
    const log = this.log;
    while (log.length > mark) {
      const amount = log.pop() ?? 0;
      const target = log.pop() ?? 0;
      if (target < 0) {
        const product = -1 - target;
        this.spare[product] = (this.spare[product] ?? 0) + amount;
        this.value -= amount * (this.prices[product] ?? 0);
      } else {
        this.flow[target] = (this.flow[target] ?? 0) - amount;
      }
    }
  }

  /** Põe `times` aplicações do combo; se não couberem, nada muda e volta `false`. */
  add(pattern: number, times = 1): boolean {
    const mark = this.mark();
    for (const slot of this.patternSlots[pattern] ?? []) {
      let need = (this.slotUnits[slot] ?? 0) * times;
      while (need > 0) {
        const moved = this.augment(slot, need);
        if (moved === 0) {
          this.undo(mark);
          return false;
        }
        need -= moved;
      }
    }
    return true;
  }

  /** Unidades de cada produto (índice) que os grupos do combo estão usando. */
  usedBy(pattern: number): Map<number, number> {
    const used = new Map<number, number>();
    for (const slot of this.patternSlots[pattern] ?? []) {
      for (
        let member = this.slotStart[slot] ?? 0;
        member < (this.slotEnd[slot] ?? 0);
        member += 1
      ) {
        const amount = this.flow[member] ?? 0;
        if (amount === 0) continue;
        const product = this.memberProduct[member] ?? 0;
        used.set(product, (used.get(product) ?? 0) + amount);
      }
    }
    return used;
  }

  /**
   * Leva até `need` unidades ao grupo pelo caminho até o produto livre mais caro que se
   * alcança. Devolve quantas levou (0: nenhum produto livre alcançável).
   */
  private augment(start: number, need: number): number {
    this.steps += 1;
    this.stamp += 1;
    const stamp = this.stamp;
    const { spare, flow, memberSlot, memberProduct, seenProduct, seenSlot, queue } = this;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seenSlot[start] = stamp;
    let best = -1;
    while (head < tail && best !== 0) {
      const slot = queue[head++] ?? 0;
      for (
        let member = this.slotStart[slot] ?? 0;
        member < (this.slotEnd[slot] ?? 0);
        member += 1
      ) {
        const product = memberProduct[member] ?? 0;
        if (seenProduct[product] === stamp) continue;
        seenProduct[product] = stamp;
        this.productFrom[product] = member;
        if ((spare[product] ?? 0) > 0 && (best === -1 || product < best)) best = product;
        // Grupos que têm unidade deste produto podem cedê-la e pegar outro.
        for (const other of this.productMembers[product] ?? []) {
          if ((flow[other] ?? 0) === 0) continue;
          const next = memberSlot[other] ?? 0;
          if (seenSlot[next] === stamp) continue;
          seenSlot[next] = stamp;
          this.slotFrom[next] = other;
          queue[tail++] = next;
        }
      }
    }
    if (best === -1) return 0;

    let amount = Math.min(need, spare[best] ?? 0);
    for (let product = best; ;) {
      const slot = memberSlot[this.productFrom[product] ?? 0] ?? 0;
      if (slot === start) break;
      const released = this.slotFrom[slot] ?? 0;
      amount = Math.min(amount, flow[released] ?? 0);
      product = memberProduct[released] ?? 0;
    }

    spare[best] = (spare[best] ?? 0) - amount;
    this.value += amount * (this.prices[best] ?? 0);
    this.log.push(-1 - best, amount);
    for (let product = best; ;) {
      const taken = this.productFrom[product] ?? 0;
      flow[taken] = (flow[taken] ?? 0) + amount;
      this.log.push(taken, amount);
      const slot = memberSlot[taken] ?? 0;
      if (slot === start) break;
      const released = this.slotFrom[slot] ?? 0;
      flow[released] = (flow[released] ?? 0) - amount;
      this.log.push(released, -amount);
      product = memberProduct[released] ?? 0;
    }
    return amount;
  }
}
