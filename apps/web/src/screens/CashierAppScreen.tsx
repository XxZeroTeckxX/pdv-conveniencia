// Ajustes › App do caixa: o endereço para instalar o app em outro computador da loja e
// a versão que está neste.
import { useEffect, useState } from 'react';
import { ApiError, apiGet, errorText } from '../api/client.ts';
import type { CashierAppInfo } from '../api/types.ts';
import { ErrorMessage } from '../components/Message.tsx';
import { installAddress, installedAppVersion } from '../logic/cashier-app.ts';

export function CashierAppScreen() {
  const [info, setInfo] = useState<CashierAppInfo | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet<CashierAppInfo>('/api/cashier-app')
      .then(setInfo)
      .catch((reason: unknown) => {
        if (reason instanceof ApiError && reason.code === 'NO_CASHIER_APP') setMissing(true);
        else setError(errorText(reason, 'Não consegui ver a versão do app.'));
      });
  }, []);

  const installed = installedAppVersion(navigator.userAgent);
  const address = info === null ? null : installAddress(info.endereco, window.location.origin);
  return (
    <section className="card">
      <h2>App do caixa</h2>
      <ErrorMessage text={error} />
      {missing && <p>Este servidor não tem o instalador do app do caixa.</p>}
      {info !== null && (
        <>
          <p>Para instalar em outro computador da loja, abra este endereço no navegador dele:</p>
          <p className="install-address">
            {address ?? 'o IP deste computador, com :8470/instalar no fim'}
          </p>
        </>
      )}
      <div>
        <div className="kv">
          <span>Neste computador</span>
          <strong>{installed === null ? 'Aberto no navegador' : `App ${installed}`}</strong>
        </div>
        {info !== null && (
          <div className="kv">
            <span>Versão mais nova do app</span>
            <strong>{info.versao}</strong>
          </div>
        )}
      </div>
      <p className="soft">
        O app se atualiza sozinho: a versão nova entra na próxima vez que ele for aberto.
      </p>
    </section>
  );
}
