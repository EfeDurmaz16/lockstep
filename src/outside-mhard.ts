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
  measured: boolean;
  reason?: string;
  authored: number;
  totalOps: number;
  mhard: { agree: number; total: number };
  role: { agree: number; total: number };
  rows: MhardRow[];
} {
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const authoredOps = ops.filter((op) => op.idAuthored !== false);
  const authored = authoredOps.length;
  const totalOps = ops.length;
  if (!totalOps || authored / totalOps < 0.5) {
    return {
      measured: false,
      reason: "no authored operationIds",
      authored,
      totalOps,
      mhard: { agree: 0, total: 0 },
      role: { agree: 0, total: 0 },
      rows: [],
    };
  }
  const rows = ir.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => op.idAuthored !== false)
      .map((op) => {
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
    measured: true,
    authored,
    totalOps,
    mhard: { agree: rows.filter((row) => row.agree).length, total: rows.length },
    role: { agree: rows.filter((row) => row.roleAgree).length, total: rows.length },
    rows,
  };
}
