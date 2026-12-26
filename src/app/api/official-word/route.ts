import { normalizeOfficialWord } from "../../../lib/official-word";
import {
  lookupOfficialWordCached,
  LookupBusyError,
  LookupReserveError,
} from "../../../server/official-word-cache";
import type { AuthContext } from "../../../server/auth";
import { reportFailure } from "../../../server/diagnostics";

export const runtime = "nodejs";
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  let word: string;
  try {
    if (query.getAll("word").length !== 1) throw new Error("Enter one word.");
    word = normalizeOfficialWord(query.get("word"));
  } catch {
    return Response.json(
      { error: "Enter one word of 2 to 15 English letters." },
      { status: 400, headers },
    );
  }
  let context: AuthContext | null = null;
  const respond = (data: unknown, status: number) =>
    context
      ? context.json(data, status)
      : Response.json(data, { status, headers });
  try {
    try {
      return respond(await lookupOfficialWordCached(word, request.signal), 200);
    } catch (error) {
      const account = request.headers.get("x-scrabble-user");
      if (!(error instanceof LookupReserveError) || !account) throw error;
    }
    // An account hint never grants priority. Verify only when the public
    // allowance is exhausted, with no database connection held during fetch.
    const { requireAuthContext } = await import("../../../server/auth");
    const { getSharedRepository } = await import("../../../server/database");
    const { configuredFamilyId } =
      await import("../../../server/family-config");
    const { HttpError, repositoryFailure } =
      await import("../../../server/shared-http");
    try {
      context = requireAuthContext(request);
      const user = await context.requireUser();
      if (request.headers.get("x-scrabble-user") !== user.id)
        throw new HttpError(
          401,
          "Your account changed. Reload before continuing.",
        );
      await getSharedRepository().requireWordAccess(
        { userId: user.id, email: user.email, emailVerified: true },
        configuredFamilyId(),
      );
    } catch (error) {
      return repositoryFailure(error, context);
    }
    return respond(
      await lookupOfficialWordCached(word, request.signal, "family"),
      200,
    );
  } catch (error) {
    if (error instanceof LookupBusyError) {
      const response = respond({ error: error.message }, 429);
      response.headers.set("Retry-After", "60");
      return response;
    }
    const incidentId = reportFailure("word-lookup", error);
    const response = respond(
      {
        error:
          "The official word check could not be completed. Your letters have been kept. Please retry.",
      },
      502,
    );
    response.headers.set("X-Incident-Id", incidentId);
    return response;
  }
}
