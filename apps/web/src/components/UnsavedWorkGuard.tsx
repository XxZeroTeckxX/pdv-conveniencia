// Sair de uma tela com algo por salvar pergunta antes: o menu, o "Voltar" da tela e o do
// navegador. Fechar ou recarregar a aba, quem pergunta é o próprio navegador.
import { useEffect } from 'react';
import { useBlocker } from 'react-router';
import { installedAppVersion } from '../logic/cashier-app.ts';
import { Dialog } from './Dialog.tsx';
import { hasUnsavedWork } from './unsaved-work.ts';

export function LeaveDialog({ onLeave, onStay }: { onLeave: () => void; onStay: () => void }) {
  return (
    <Dialog
      title="Sair sem salvar?"
      backLabel="Continuar aqui"
      actions={
        <button type="button" className="danger" onClick={onLeave}>
          Sair sem salvar
        </button>
      }
      onClose={onStay}
    >
      <p>O que você mudou nesta tela ainda não foi salvo.</p>
    </Dialog>
  );
}

export function UnsavedWorkGuard() {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      hasUnsavedWork() &&
      currentLocation.pathname + currentLocation.search !==
        nextLocation.pathname + nextLocation.search,
  );

  useEffect(() => {
    // No app do caixa, isto seguraria a janela aberta sem dizer nada.
    if (installedAppVersion(navigator.userAgent) !== null) return undefined;
    const ask = (event: BeforeUnloadEvent): void => {
      if (hasUnsavedWork()) event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      window.removeEventListener('beforeunload', ask);
    };
  }, []);

  if (blocker.state !== 'blocked') return null;
  return (
    <LeaveDialog
      onLeave={() => {
        blocker.proceed();
      }}
      onStay={() => {
        blocker.reset();
      }}
    />
  );
}
