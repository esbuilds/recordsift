// Endpoints for the tree checkup (owned by the checkup workstream). Included by http.ts.
import { z } from 'zod';
import type { Db } from '../../core/db.ts';
import { json, type Route } from '../route.ts';
import * as C from '../../core/checkup.ts';
import { FACT_STATUSES, FINDING_STATUSES, NOTE_MAX } from '../../core/checkupText.ts';

const id = z.string().min(1).max(200);
const note = z.string().max(NOTE_MAX * 4).optional(); // trimmed to NOTE_MAX after whitespace is collapsed
const flag = z.enum(['0', '1']).optional();

export function checkupRoutes(db: Db): Route[] {
  return [
    ['GET', /^\/api\/checkup$/, (_r, u) => {
      const q = z.object({ dataset: id, root: id.optional(), depth: z.coerce.number().int().min(1).max(C.CHECKUP_LIMITS.maxGenerations).optional() }).parse(Object.fromEntries(u.searchParams));
      C.purgeDeletedDatasets(db); // review marks of datasets deleted in the app go with them
      return C.checkup(db, { datasetId: q.dataset, rootId: q.root, depth: q.depth });
    }],
    ['PUT', /^\/api\/checkup\/home$/, async (req) => {
      const b = z.object({ dataset: id, personId: id.nullable() }).parse(await json(req));
      return C.setHomePerson(db, b.dataset, b.personId);
    }],
    // Review marks for the facts the inspector lists for one person.
    ['GET', /^\/api\/checkup\/facts$/, (_r, u) => C.personFactReviews(db, id.parse(u.searchParams.get('person')))],
    ['PUT', /^\/api\/checkup\/fact$/, async (req) => {
      const b = z.object({ eventId: id, status: z.enum(FACT_STATUSES), note }).parse(await json(req));
      return C.setFactReview(db, b.eventId, b);
    }],
    ['PUT', /^\/api\/checkup\/finding$/, async (req) => {
      const b = z.object({ dataset: id, key: z.string().min(1).max(4000), status: z.enum(FINDING_STATUSES), note }).parse(await json(req));
      return C.setFindingReview(db, b.dataset, b.key, b);
    }],
    ['POST', /^\/api\/checkup\/orphans\/clear$/, async (req) => C.clearOrphans(db, z.object({ dataset: id }).parse(await json(req)).dataset)],
    ['POST', /^\/api\/checkup\/carry$/, async (req) => {
      const b = z.object({ from: id, to: id }).parse(await json(req));
      return C.carryReviews(db, b.from, b.to);
    }],
    // Rows for the research to-do. The UI formats them through the privacy mask before saving a file.
    ['GET', /^\/api\/checkup\/log$/, (_r, u) => {
      const q = z.object({ dataset: id, includeLiving: flag }).parse(Object.fromEntries(u.searchParams));
      return C.researchLog(db, { datasetId: q.dataset, includeLiving: q.includeLiving === '1' });
    }],
  ];
}
