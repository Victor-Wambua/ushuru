import { formatAmount, formatKes } from '../../../shared/money.ts';
import { formatDate, formatDateLong, formatDateTime } from '../../../shared/time.ts';

export { formatAmount, formatDate, formatDateLong, formatDateTime, formatKes };

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;
