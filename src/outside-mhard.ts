import type { ApiIR } from "./ir.js";
import { impliedRoleFromMethod, namesAgree } from "./semantic.js";
import { nameOperation } from "./semantic-name.js";

export interface MhardRow {
  operationId: string;
  method: string;
  path: string;
  ours: string;
  human: string;
  agree: boolean;
  oursKind: string;
  impliedRole: string;
  roleAgree: boolean;
}

export function scoreMhard(ir: ApiIR): {
  mhard: { agree: number; total: number };
  role: { agree: number; total: number };
  rows: MhardRow[];
} {
  const rows = ir.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const named = nameOperation(op);
      const ours = `${named.resource}.${named.method}`;
      const human = op.id;
      const impliedRole = impliedRoleFromMethod(human);
      return {
        operationId: op.id,
        method: op.method,
        path: op.path,
        ours,
        human,
        agree: namesAgree(ours, human),
        oursKind: named.role,
        impliedRole,
        roleAgree: named.role === impliedRole,
      };
    }),
  );
  return {
    mhard: { agree: rows.filter((row) => row.agree).length, total: rows.length },
    role: { agree: rows.filter((row) => row.roleAgree).length, total: rows.length },
    rows,
  };
}
