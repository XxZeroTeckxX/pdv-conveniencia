// Com o Num Lock desligado, o teclado numérico manda setas e Del no lugar dos números: nada
// aparecia no campo, e nada dizia por quê. A faixa sai no primeiro número que vale.
import { useEffect, useState } from 'react';
import { isNumpadOff } from '../logic/focus.ts';

export function NumLockBanner() {
  const [off, setOff] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (isNumpadOff(event)) setOff(true);
      else if (event.key === 'NumLock' || event.code.startsWith('Numpad')) setOff(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);
  if (!off) return null;
  return (
    <div className="connection-banner maintenance" role="alert">
      <strong>Os números do canto do teclado estão desligados.</strong> Tecle Num Lock.
    </div>
  );
}
