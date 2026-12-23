// Dois computadores no mesmo cadastro. Salvar o formulário inteiro desfazia, calado, o
// que o outro tinha mudado. Aqui, campo a campo: o que a pessoa digitou fica; o que só mudou em
// outro lugar entra; e o que mudou nos dois é a pessoa quem decide.

/** Como ler cada campo para comparar: "6" e "6,00" são o mesmo preço. */
export type FieldReaders<Form, Field extends keyof Form> = Readonly<
  Record<Field, (form: Form) => string | number | boolean | null>
>;

export interface MergeResult<Form, Field> {
  form: Form;
  /** O que veio do outro lugar. */
  taken: Field[];
  /** Mudou nos dois, com valores diferentes: fica o digitado aqui, e a tela avisa. */
  clashes: Field[];
}

/** `opened`: como estava ao abrir; `typed`: a tela agora; `current`: o que está gravado. */
export function mergeFields<Form extends object, Field extends keyof Form>(
  opened: Form,
  typed: Form,
  current: Form,
  readers: FieldReaders<Form, Field>,
): MergeResult<Form, Field> {
  const form = { ...typed };
  const taken: Field[] = [];
  const clashes: Field[] = [];
  for (const field of Object.keys(readers) as Field[]) {
    const read = readers[field];
    const now = read(current);
    if (now === read(opened) || now === read(typed)) continue;
    if (read(typed) === read(opened)) {
      form[field] = current[field];
      taken.push(field);
    } else {
      clashes.push(field);
    }
  }
  return { form, taken, clashes };
}

/** Os dois dizem a mesma coisa? */
export function sameFields<Form, Field extends keyof Form>(
  a: Form,
  b: Form,
  readers: FieldReaders<Form, Field>,
): boolean {
  return (Object.keys(readers) as Field[]).every(
    (field) => readers[field](a) === readers[field](b),
  );
}

export const SAVED = 'Salvo.';

/** "Salvo." e, se algo mudou por fora (outro computador, a entrada de mercadoria), o quê. */
export function savedText(taken: readonly string[], saved = SAVED): string {
  return taken.length === 0
    ? saved
    : `${saved} Com esta tela aberta, também mudou: ${taken.join(', ')}.`;
}

/** O que mudou nos dois lugares, com o valor que está gravado agora. */
export function clashText(what: string, clashes: readonly string[]): string {
  return (
    `Com esta tela aberta, ${what} mudou em outro lugar: ${clashes.join(', ')}. ` +
    'Confira o que você digitou e salve de novo.'
  );
}
