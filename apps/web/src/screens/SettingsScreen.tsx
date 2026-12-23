// Ajustes › Loja e Ajustes › Taxas do cartão: todos veem e mudam. Cada mudança vai
// para o Histórico com o valor antigo e o novo.
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, WEEKDAY_LABELS, type StoreDay } from '@pdv/domain';
import { selectOnFocus } from '../components/select-on-focus.ts';
import { closesNextDay, feeFields, storeFields } from '../logic/settings-form.ts';
import { NumberInText, SettingsCard } from './settings/SettingsForm.tsx';
import { useSettingsForm } from './settings/useSettingsForm.ts';

function StoreHours({
  days,
  onChange,
}: {
  days: readonly StoreDay[];
  onChange: (days: StoreDay[]) => void;
}) {
  const setDay = (index: number, changes: Partial<StoreDay>): void => {
    onChange(days.map((day, i) => (i === index ? { ...day, ...changes } : day)));
  };
  return (
    <table className="table compact store-hours">
      <tbody>
        {days.map((day, index) => {
          const name = WEEKDAY_LABELS[index] ?? '';
          return (
            <tr key={name}>
              <td>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={day.open}
                    onChange={(e) => {
                      setDay(index, { open: e.target.checked });
                    }}
                  />
                  {name}
                </label>
              </td>
              <td>
                {day.open ? (
                  <span className="inline">
                    <input
                      type="time"
                      aria-label={`${name}: abre às`}
                      value={day.opensAt}
                      onChange={(e) => {
                        setDay(index, { opensAt: e.target.value });
                      }}
                    />
                    às
                    <input
                      type="time"
                      aria-label={`${name}: fecha às`}
                      value={day.closesAt}
                      onChange={(e) => {
                        setDay(index, { closesAt: e.target.value });
                      }}
                    />
                    {closesNextDay(day.opensAt, day.closesAt) && (
                      <small className="soft">do dia seguinte</small>
                    )}
                  </span>
                ) : (
                  <span className="soft">Fechada</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function SettingsScreen() {
  const settings = useSettingsForm(storeFields);
  return (
    <SettingsCard settings={settings}>
      {(form) => (
        <>
          <h2>Horário da loja</h2>
          <StoreHours
            days={form.storeHours}
            onChange={(storeHours) => {
              settings.change({ storeHours });
            }}
          />

          <h2>Avisos</h2>
          <NumberInText
            before="Lembrar de fechar o caixa"
            after="minutos depois da hora de fechar"
            value={form.openCashWarningMinutes}
            onChange={(openCashWarningMinutes) => {
              settings.change({ openCashWarningMinutes });
            }}
          />
          <NumberInText
            before="Avisar"
            after="dias antes de um produto vencer"
            value={form.expiryAlertDays}
            onChange={(expiryAlertDays) => {
              settings.change({ expiryAlertDays });
            }}
          />

          <h2>Produto sem estoque no sistema</h2>
          <label className="inline">
            <input
              type="radio"
              name="stockPolicy"
              checked={form.stockPolicy === 'allow-with-warning'}
              onChange={() => {
                settings.change({ stockPolicy: 'allow-with-warning' });
              }}
            />
            Vender e avisar que falta lançar a mercadoria
          </label>
          <label className="inline">
            <input
              type="radio"
              name="stockPolicy"
              checked={form.stockPolicy === 'block'}
              onChange={() => {
                settings.change({ stockPolicy: 'block' });
              }}
            />
            Não deixar vender
          </label>
        </>
      )}
    </SettingsCard>
  );
}

export function FeesScreen() {
  const settings = useSettingsForm(feeFields);
  return (
    <SettingsCard settings={settings}>
      {(form) => (
        <>
          <h2>Taxas do cartão (%)</h2>
          <p className="soft">
            Quanto a maquininha ou o banco cobra de cada venda. O sistema desconta do lucro.
          </p>
          <div className="fees">
            {PAYMENT_METHODS.map((method) => (
              <label key={method}>
                {PAYMENT_METHOD_LABELS[method]}
                <input
                  inputMode="decimal"
                  maxLength={10}
                  value={form[method]}
                  {...selectOnFocus}
                  onChange={(e) => {
                    settings.change({ [method]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          <p className="soft">A taxa nova vale para as próximas vendas.</p>
        </>
      )}
    </SettingsCard>
  );
}
