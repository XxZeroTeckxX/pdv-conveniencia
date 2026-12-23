// Com o caixa fechado, o caminho para vender: abrir o de hoje ou, de madrugada, reabrir o da
// noite. As telas diziam só "Abrir o caixa", e a de Caixa punha "Reabrir" primeiro.
import { Link } from 'react-router';
import { useCashStatus } from './cash-status.ts';

export function OpenCashLink({ className }: { className?: string }) {
  const { status } = useCashStatus();
  return (
    <Link className={className} to="/caixa">
      {status?.canReopen === true ? 'Reabrir o caixa' : 'Abrir o caixa'}
    </Link>
  );
}
