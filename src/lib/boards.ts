/** School boards a child can be on — same values as the children.board check (migration 0015). */
export const BOARDS = ['IB', 'CBSE', 'CAIE', 'CISCE', 'STATE'] as const;
export type Board = (typeof BOARDS)[number];

export const BOARD_LABEL: Record<Board, string> = {
  IB: 'IB',
  CBSE: 'CBSE',
  CAIE: 'Cambridge (CAIE)',
  CISCE: 'ICSE / ISC (CISCE)',
  STATE: 'State board',
};

export function isBoard(value: unknown): value is Board {
  return typeof value === 'string' && (BOARDS as readonly string[]).includes(value);
}
