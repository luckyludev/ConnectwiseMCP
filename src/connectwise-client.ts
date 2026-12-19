import type { ConnectWiseCredentials } from "./connectwise-profile";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_SCHEDULE_OR_TIME_ENTRY_DURATION_MS = 24 * 60 * 60 * 1_000;
export const MAX_CONNECTWISE_RESPONSE_CHUNKS = 4_096;
export const MAX_IMAGE_UPLOAD_BYTES = 1_000_000;
export const CONNECTWISE_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;

export type ConnectWiseImageMimeType =
  (typeof CONNECTWISE_IMAGE_MIME_TYPES)[number];
export type ConnectWiseDocumentRecordType = "Ticket" | "TimeEntry";

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cleanup only; callers receive the sanitized primary error.
  }
}

async function cancelReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // Best-effort cleanup only; callers receive the sanitized primary error.
  }
}

async function readBoundedResponse(
  response: Response,
  maxBytes: number = MAX_RESPONSE_BYTES,
  overflowMessage: string = "ConnectWise response too large",
): Promise<string> {
  const declaredLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelResponseBody(response);
    throw new Error(overflowMessage);
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let chunkCount = 0;
  let text = "";
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      await cancelReader(reader);
      throw new Error("ConnectWise response unavailable");
    }
    const { done, value } = chunk;
    if (done) break;
    chunkCount += 1;
    if (chunkCount > MAX_CONNECTWISE_RESPONSE_CHUNKS) {
      await cancelReader(reader);
      throw new Error(overflowMessage);
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await cancelReader(reader);
      throw new Error(overflowMessage);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export type ConnectWiseClientDependencies = {
  fetcher?: typeof fetch;
  timeoutMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  log?: (message: string) => void;
};

export type ConnectWiseClient = {
  getServiceTicket(ticketId: number): Promise<unknown>;
  getServiceTicketStatus(ticketId: number): Promise<unknown>;
  getCompanyDetails(companyId: number): Promise<unknown>;
  getContactDetails(contactId: number): Promise<unknown>;
  getTicketNotes(
    ticketId: number,
    pageSize: number,
    visibility: { includeInternal: boolean; includeExternal: boolean },
  ): Promise<unknown>;
  getTicketAttachments(ticketId: number, pageSize: number): Promise<unknown>;
  getTicketAttachment(ticketId: number, documentId: number): Promise<unknown>;
  getTicketTasks(ticketId: number, pageSize: number): Promise<unknown>;
  getTicketTimeEntries(ticketId: number, pageSize: number): Promise<unknown>;
  createTicketNote(
    ticketId: number,
    input: {
      text: string;
      internalOnly: boolean;
      resolutionNote: boolean;
      issueNote: boolean;
    },
  ): Promise<unknown>;
  attachImageToTicket(
    ticketId: number,
    input: { filename: string; base64: string; mimeType: string },
  ): Promise<unknown>;
  attachImageToTimeEntry(
    timeEntryId: number,
    input: { filename: string; base64: string; mimeType: string },
  ): Promise<unknown>;
  getServiceBoards(): Promise<unknown>;
  getBoardStatuses(boardId: number): Promise<unknown>;
  getBoardTypes(boardId: number): Promise<unknown>;
  listBoardTickets(boardId: number, pageSize: number): Promise<unknown>;
  getServiceStatuses(): Promise<unknown>;
  getServicePriorities(): Promise<unknown>;
  getServiceSources(): Promise<unknown>;
  getMyMember(): Promise<unknown>;
  searchMembers(query: string, pageSize: number): Promise<unknown>;
  searchCompanies(query: string, pageSize: number): Promise<unknown>;
  searchContacts(query: string, pageSize: number): Promise<unknown>;
  listTimeEntries(pageSize: number): Promise<unknown>;
  listScheduleEntries(pageSize: number): Promise<unknown>;
  getTimeSheets(pageSize: number): Promise<unknown>;
  downloadDocument(documentId: number): Promise<{
    base64: string;
    mimeType: string;
    byteLength: number;
  }>;
  uploadImageDocument(
    recordType: ConnectWiseDocumentRecordType,
    recordId: number,
    input: {
      fileName: string;
      mimeType: ConnectWiseImageMimeType;
      base64: string;
      title?: string;
      privateFlag: boolean;
    },
  ): Promise<unknown>;
  catalogGet(
    route: string,
    params: Record<string, string | number>,
  ): Promise<unknown>;
  searchServiceTickets(searchText: string, pageSize: number): Promise<unknown>;
  getAgreement(agreementId: number): Promise<unknown>;
  getAgreementAdditions(
    agreementId: number,
    pageSize: number,
  ): Promise<unknown>;
  searchAgreementAdditions(
    agreementId: number,
    filters: {
      productName?: string;
      dateFrom?: string;
      dateTo?: string;
    },
    pageSize: number,
  ): Promise<unknown>;
  getAgreementAdditionSummary(
    agreementId: number,
    pageSize: number,
  ): Promise<unknown>;
  createAgreementAddition(
    agreementId: number,
    input: {
      productId: number;
      quantity: number;
      unitPrice: number;
      effectiveDate: string;
      description?: string;
      billableOption: "Billable" | "DoNotBill" | "NoCharge";
    },
  ): Promise<unknown>;
  getRecentAgreementInvoices(
    agreementId: number,
    pageSize: number,
  ): Promise<unknown>;
  createScheduleEntry(input: {
    dateStart: string;
    dateEnd: string;
    objectId?: number;
    objectType?: number;
    statusId?: number;
    allowConflicts?: boolean;
    doneFlag?: boolean;
    name?: string;
    whereId?: number;
  }): Promise<unknown>;
  updateScheduleEntry(
    entryId: number,
    input: {
      dateStart?: string;
      dateEnd?: string;
      statusId?: number;
      doneFlag?: boolean;
      name?: string;
      allowConflicts?: boolean;
      whereId?: number;
    },
  ): Promise<unknown>;
  deleteScheduleEntry(entryId: number): Promise<void>;
  openScheduleEntriesForObject(objectId: number): Promise<unknown[]>;
  createServiceTicket(input: {
    companyId: number;
    summary: string;
    boardId?: number;
    statusId?: number;
    contactId?: number;
    priorityId?: number;
    typeId?: number;
    ownerId?: number;
    initialDescription?: string;
  }): Promise<unknown>;
  updateServiceTicket(
    ticketId: number,
    input: {
      ownerId?: number;
      statusId?: number;
      boardId?: number;
      priorityId?: number;
      typeId?: number;
      summary?: string;
      contactId?: number;
    },
  ): Promise<unknown>;
  createTimeEntry(input: {
    timeStart: string;
    timeEnd: string;
    notes?: string;
    ticketId?: number;
    chargeToId?: number;
    workTypeId?: number;
    billableOption?: "Billable" | "DoNotBill" | "NoCharge";
  }): Promise<unknown>;
};

export type ConnectWiseRequestDiagnostics = {
  method: string;
  path: string;
};

export type ConnectWiseUserErrorCode =
  "timezone_required" | "timesheet_pending" | "invalid_board_status";

export class ConnectWiseUserError extends Error {
  constructor(readonly code: ConnectWiseUserErrorCode) {
    super(
      code === "timezone_required"
        ? "Date/time values require an explicit timezone offset"
        : code === "timesheet_pending"
          ? "A timesheet is pending approval"
          : "The selected status is not valid on the selected board",
    );
    this.name = "ConnectWiseUserError";
  }
}

export class ConnectWiseRequestError extends Error {
  constructor(
    readonly status: number,
    readonly diagnostics?: ConnectWiseRequestDiagnostics,
  ) {
    super(
      `ConnectWise request failed (${status})${diagnostics ? ` at ${diagnostics.method} ${diagnostics.path}` : ""}`,
    );
    this.name = "ConnectWiseRequestError";
  }
}

export class ConnectWiseIndeterminateWriteError extends Error {
  constructor() {
    super("ConnectWise write outcome could not be confirmed");
    this.name = "ConnectWiseIndeterminateWriteError";
  }
}

export class ConnectWisePartialServiceTicketCreateError extends Error {
  constructor(readonly ticketId: number) {
    super(
      "ConnectWise service ticket was created but its initial description failed",
    );
    this.name = "ConnectWisePartialServiceTicketCreateError";
  }
}

export class ConnectWisePartialTicketNoteWriteError extends Error {
  constructor(readonly attachmentId: number) {
    super(
      "ConnectWise image attachment was created but the ticket note was not confirmed",
    );
    this.name = "ConnectWisePartialTicketNoteWriteError";
  }
}

class ConnectWiseRedirectError extends Error {
  constructor(status: number) {
    super(
      `ConnectWise redirected the request (${status}); redirects are not followed`,
    );
    this.name = "ConnectWiseRedirectError";
  }
}

export class ConnectWiseDownloadError extends Error {
  constructor(readonly status: number) {
    super(`ConnectWise download failed (${status})`);
    this.name = "ConnectWiseDownloadError";
  }
}

export const MAX_DOWNLOAD_BYTES = 6_000_000;

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelResponseBody(response);
    throw new Error("ConnectWise download too large");
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let chunkCount = 0;
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      await cancelReader(reader);
      throw new Error("ConnectWise download unavailable");
    }
    const { done, value } = chunk;
    if (done) break;
    chunkCount += 1;
    if (chunkCount > MAX_CONNECTWISE_RESPONSE_CHUNKS) {
      await cancelReader(reader);
      throw new Error("ConnectWise download too large");
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await cancelReader(reader);
      throw new Error("ConnectWise download too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const IMAGE_FILE_EXTENSIONS: Record<
  ConnectWiseImageMimeType,
  readonly string[]
> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
};

function isConnectWiseImageMimeType(
  value: string,
): value is ConnectWiseImageMimeType {
  return (CONNECTWISE_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

function imageFileName(
  value: string,
  mimeType: ConnectWiseImageMimeType,
): string {
  const trimmed = value.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > 128 ||
    /[\u0000-\u001F\u007F/\\]/.test(trimmed) ||
    !/^[A-Za-z0-9][A-Za-z0-9._ ()-]*$/.test(trimmed)
  ) {
    throw new Error("Invalid image file name");
  }
  const lower = trimmed.toLowerCase();
  if (!IMAGE_FILE_EXTENSIONS[mimeType].some((ext) => lower.endsWith(ext))) {
    throw new Error("Image file extension does not match MIME type");
  }
  return trimmed;
}

function imageTitle(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > 200 ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    throw new Error("Invalid image title");
  }
  return trimmed;
}

function hasImageSignature(
  bytes: Uint8Array,
  mimeType: ConnectWiseImageMimeType,
): boolean {
  const startsWith = (...values: number[]) =>
    values.every((value, index) => bytes[index] === value);
  if (mimeType === "image/jpeg") {
    return startsWith(0xff, 0xd8, 0xff);
  }
  if (mimeType === "image/png") {
    return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  }
  if (mimeType === "image/gif") {
    return (
      startsWith(0x47, 0x49, 0x46, 0x38, 0x37, 0x61) ||
      startsWith(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)
    );
  }
  return (
    startsWith(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function decodeConnectWiseImageBase64(
  value: string,
  mimeType: string,
): Uint8Array {
  if (!isConnectWiseImageMimeType(mimeType)) {
    throw new Error("Unsupported image MIME type");
  }
  const maxEncodedLength = 4 * Math.ceil(MAX_IMAGE_UPLOAD_BYTES / 3);
  if (
    value.length < 4 ||
    value.length > maxEncodedLength ||
    value.length % 4 !== 0 ||
    /\s/.test(value)
  ) {
    throw new Error("Invalid or oversized image data");
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Invalid image data");
  }
  if (binary.length < 1 || binary.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error("Invalid or oversized image data");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (bytesToBase64(bytes) !== value || !hasImageSignature(bytes, mimeType)) {
    throw new Error("Image data does not match the declared MIME type");
  }
  return bytes;
}

type CatalogRoute = {
  path: (params: Record<string, string | number>) => string;
  query?: (
    params: Record<string, string | number>,
  ) => Record<string, string | number> & { pageSize: string | number };
  required: string[];
  allowed: string[];
  transform?: (value: unknown) => unknown;
};

function scheduleDateStartTimestamps(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const timestamps = value.map((entry) =>
    strictIsoTimestampMs((entry as Record<string, unknown>)?.dateStart),
  );
  if (timestamps.some((timestamp) => !Number.isFinite(timestamp))) {
    throw new Error("ConnectWise schedule entry has invalid dateStart");
  }
  return timestamps;
}

const SCHEDULE_CANDIDATE_PAGE_SIZE = 50;

// CW rejects orderBy on schedule entries, so order them in the worker. Require
// a unique positive ID as a total-order tie-breaker and fail closed when an
// entry cannot participate in the promised deterministic ordering.
function sortByDateStart(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) return value;
  const items = value as Array<Record<string, unknown>>;
  const timestamps = scheduleDateStartTimestamps(items);
  const seenIds = new Set<number>();
  const sortable = items.map((entry, index) => {
    const id = entry.id;
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      seenIds.has(id)
    ) {
      throw new Error("ConnectWise schedule entry has invalid or duplicate ID");
    }
    seenIds.add(id);
    return { entry, id, timestamp: timestamps[index]! };
  });
  return sortable
    .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id)
    .map(({ entry }) => entry);
}

function deterministicScheduleWindow(
  value: unknown,
  pageSize: number,
): unknown {
  if (!Array.isArray(value)) {
    throw new Error("ConnectWise schedule response was not a list");
  }
  if (value.length >= SCHEDULE_CANDIDATE_PAGE_SIZE) {
    throw new Error("ConnectWise schedule candidate set may be truncated");
  }
  const sorted = sortByDateStart(value);
  return (sorted as unknown[]).slice(0, pageSize);
}

export const CATALOG_ROUTE_IDS = [
  "service.boards.statuses",
  "service.boards.types",
  "service.tickets.byStatus",
  "service.tickets.byOwner",
  "company.configurations",
  "system.documents",
  "finance.agreements.byName",
  "time.entries.byMember",
  "schedule.entries.byMember",
] as const;

export type CatalogRouteId = (typeof CATALOG_ROUTE_IDS)[number];

const MEMBER_SCOPED_CATALOG_ROUTES = new Set<CatalogRouteId>([
  "service.tickets.byOwner",
  "time.entries.byMember",
  "schedule.entries.byMember",
]);

const TARGETED_SEARCH_CATALOG_ROUTES = new Set<CatalogRouteId>([
  "company.configurations",
  "finance.agreements.byName",
]);

const SERVICE_TICKET_LOOKUP_FIELDS = "id,status";
const SERVICE_TICKET_UPDATE_SOURCE_FIELDS = "id";
const SCHEDULE_ENTRY_CREATE_RESULT_FIELDS =
  "id,member,objectId,type,status,dateStart,dateEnd,doneFlag,name,where,allowScheduleConflictsFlag";
const SCHEDULE_ENTRY_UPDATE_RESULT_FIELDS =
  "id,member,status,dateStart,dateEnd,doneFlag,name,where,allowScheduleConflictsFlag";
const SCHEDULE_ENTRY_OWNERSHIP_FIELDS = "id,member";
const SCHEDULE_ENTRY_UPDATE_SOURCE_FIELDS = "id,member,dateStart,dateEnd";
// `_info` preserves the created/updated metadata exposed by the ticket projector.
const SERVICE_TICKET_READ_FIELDS =
  "id,summary,company,board,status,priority,type,owner,contact,closedFlag,closedDate,dateResolved,_info";
const SERVICE_TICKET_UPDATE_RESULT_FIELDS = SERVICE_TICKET_READ_FIELDS;
const MEMBER_DETAIL_FIELDS = "id,name,firstName,lastName,email,phone,status";
const MEMBER_SEARCH_FIELDS = "id,name,status";
const COMPANY_SEARCH_FIELDS = "id,name,phoneNumber,addressLine1,status";
const CONTACT_SEARCH_FIELDS =
  "id,name,firstName,lastName,title,phone,cellPhone,email,company";
const CONFIGURATION_COLLECTION_FIELDS =
  "id,name,type,status,company,site,contact";
const AGREEMENT_COLLECTION_FIELDS =
  "id,name,type,company,agreementStatus,billingCycle,billAmount,nextInvoiceDate";
const AGREEMENT_ADDITION_COLLECTION_FIELDS =
  "id,product,quantity,unitPrice,unitCost,extPrice,extCost,effectiveDate,cancelledDate,billCustomer,description,agreementId";
const AGREEMENT_ADDITION_SUMMARY_FIELDS =
  "id,extPrice,extCost,effectiveDate,agreementId";
const AGREEMENT_INVOICE_COLLECTION_FIELDS =
  "id,invoiceNumber,total,date,agreement";
const TIME_ENTRY_COLLECTION_FIELDS =
  "id,actualHours,timeStart,member,notes,workType";
const TICKET_TIME_ENTRY_RELATIONSHIP_FIELDS = `${TIME_ENTRY_COLLECTION_FIELDS},dateEntered,chargeToType,chargeToId`;
const TIME_ENTRY_READ_FIELDS = `${TIME_ENTRY_COLLECTION_FIELDS},dateEntered,chargeToType`;
const TIME_ENTRY_CREATE_RESULT_FIELDS = `${TIME_ENTRY_READ_FIELDS},timeEnd,chargeToId,billableOption`;
const SCHEDULE_ENTRY_COLLECTION_FIELDS =
  "id,member,dateStart,dateEnd,name,hours,doneFlag,type,status";
const SCHEDULE_ENTRY_OBJECT_RELATIONSHIP_FIELDS = `${SCHEDULE_ENTRY_COLLECTION_FIELDS},objectId`;
const TIME_SHEET_COLLECTION_FIELDS =
  "id,member,year,period,dateStart,dateEnd,status,hours,deadline";
const TIME_SHEET_PENDING_FIELDS = "id,member,status";
const SERVICE_TICKET_NOTE_COLLECTION_FIELDS =
  "id,text,dateCreated,createdBy,internalFlag,internalAnalysisFlag,externalFlag,resolutionFlag,issueFlag,detailDescriptionFlag,contact";
const SERVICE_TICKET_NOTE_RELATIONSHIP_FIELDS = `${SERVICE_TICKET_NOTE_COLLECTION_FIELDS},ticketId`;
const TICKET_ATTACHMENT_COLLECTION_FIELDS =
  "id,title,fileName,size,documentType,owner,createdOnDate,_info,publicFlag,readOnlyFlag,linkFlag,imageFlag";
const TICKET_ATTACHMENT_RELATIONSHIP_FIELDS = `${TICKET_ATTACHMENT_COLLECTION_FIELDS},recordType,recordId`;
const TICKET_ATTACHMENT_AUTHORIZATION_FIELDS = "id,recordType,recordId";
const TICKET_TASK_COLLECTION_FIELDS = "id,summary,priority,notes,closedFlag";
const TICKET_TASK_RELATIONSHIP_FIELDS = `${TICKET_TASK_COLLECTION_FIELDS},ticketId`;
const SERVICE_BOARD_COLLECTION_FIELDS = "id,name";
const BOARD_STATUS_COLLECTION_FIELDS = "id,name";
const BOARD_TYPE_COLLECTION_FIELDS = "id,name";
const SERVICE_STATUS_COLLECTION_FIELDS = "id,name";
const SERVICE_PRIORITY_COLLECTION_FIELDS = "id,name";
const SERVICE_SOURCE_COLLECTION_FIELDS = "id,name";
const CATALOG_ID_PARAMS = new Set([
  "boardId",
  "memberId",
  "recordId",
  "statusId",
]);

const CATALOG_ROUTES: Record<CatalogRouteId, CatalogRoute> = {
  "service.boards.statuses": {
    path: (p) => `/service/boards/${p.boardId}/statuses`,
    query: (p) => ({
      fields: BOARD_STATUS_COLLECTION_FIELDS,
      orderBy: "id asc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["boardId"],
    allowed: ["boardId", "pageSize"],
  },
  "service.boards.types": {
    path: (p) => `/service/boards/${p.boardId}/types`,
    query: (p) => ({
      fields: BOARD_TYPE_COLLECTION_FIELDS,
      orderBy: "id asc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["boardId"],
    allowed: ["boardId", "pageSize"],
  },
  "service.tickets.byStatus": {
    path: () => "/service/tickets",
    query: (p) => ({
      conditions: `status/id=${p.statusId}`,
      fields: SERVICE_TICKET_READ_FIELDS,
      orderBy: "dateEntered desc,id desc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["statusId"],
    allowed: ["statusId", "pageSize"],
  },
  "service.tickets.byOwner": {
    path: () => "/service/tickets",
    // Filters on ticket OWNER (member/id) — not assigned resources.
    query: (p) => {
      if (
        p.includeClosed !== undefined &&
        p.includeClosed !== "true" &&
        p.includeClosed !== "false"
      ) {
        throw new Error("includeClosed must be 'true' or 'false'");
      }
      return {
        conditions: [
          `owner/id=${p.memberId}`,
          ...(p.includeClosed === "true" ? [] : ["closedFlag=false"]),
        ].join(" and "),
        fields: SERVICE_TICKET_READ_FIELDS,
        orderBy: "dateEntered desc,id desc",
        pageSize: p.pageSize ?? 20,
      };
    },
    required: ["memberId"],
    allowed: ["memberId", "includeClosed", "pageSize"],
  },
  "company.configurations": {
    path: () => "/company/configurations",
    query: (p) => ({
      conditions: `name like '%${targetedSearchString(String(p.query))}%'`,
      fields: CONFIGURATION_COLLECTION_FIELDS,
      orderBy: "id asc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["query"],
    allowed: ["query", "pageSize"],
  },
  "system.documents": {
    path: () => "/system/documents",
    query: (p) => ({
      recordType: "Ticket",
      recordId: Number(p.recordId),
      fields: TICKET_ATTACHMENT_RELATIONSHIP_FIELDS,
      orderBy: "id asc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["recordId"],
    allowed: ["recordId", "pageSize"],
  },
  "finance.agreements.byName": {
    path: () => "/finance/agreements",
    query: (p) => ({
      conditions: `name like '%${targetedSearchString(String(p.name))}%'`,
      fields: AGREEMENT_COLLECTION_FIELDS,
      orderBy: "id asc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["name"],
    allowed: ["name", "pageSize"],
  },
  "time.entries.byMember": {
    path: () => "/time/entries",
    query: (p) => ({
      conditions: `member/id=${p.memberId}`,
      fields: TIME_ENTRY_READ_FIELDS,
      orderBy: "dateEntered desc,id desc",
      pageSize: p.pageSize ?? 20,
    }),
    required: ["memberId"],
    allowed: ["memberId", "pageSize"],
  },
  "schedule.entries.byMember": {
    path: () => "/schedule/entries",
    query: (p) => ({
      conditions: [
        `member/id=${p.memberId}`,
        ...scheduleDateConditions(p),
      ].join(" and "),
      fields: SCHEDULE_ENTRY_COLLECTION_FIELDS,
      // CW cannot order this endpoint. Fetch the maximum bounded candidate set
      // so the worker can prove it is complete before slicing the caller's
      // requested deterministic window.
      pageSize: SCHEDULE_CANDIDATE_PAGE_SIZE,
    }),
    required: ["memberId"],
    allowed: ["memberId", "startDate", "endDate", "pageSize"],
  },
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoDateToUtcMs(value: string, label: string): number {
  if (!ISO_DATE.test(value)) {
    throw new Error(`Invalid ${label} (expected YYYY-MM-DD)`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ${label} calendar date`);
  }
  return parsed.getTime();
}

function scheduleDateConditions(
  p: Readonly<Record<string, unknown>>,
): string[] {
  const hasStart = p.startDate !== undefined;
  const hasEnd = p.endDate !== undefined;
  if (hasStart !== hasEnd) {
    throw new Error("startDate and endDate must be provided together");
  }
  if (!hasStart) return [];

  const startDate = String(p.startDate);
  const endDate = String(p.endDate);
  const startMs = isoDateToUtcMs(startDate, "startDate");
  const endMs = isoDateToUtcMs(endDate, "endDate");
  if (endMs < startMs) {
    throw new Error("endDate must be on or after startDate");
  }
  if (endMs - startMs > 30 * 86_400_000) {
    throw new Error("Date range must be 31 days or less");
  }
  // CW requires the dateStart field and square-bracket datetime literals.
  return [`dateStart >= [${startDate}]`, `dateStart <= [${endDate}T23:59:59]`];
}

function assertScheduleDateRange(
  value: unknown,
  startDate: string,
  endDate: string,
): void {
  const startMs = isoDateToUtcMs(startDate, "startDate");
  const endMs = isoDateToUtcMs(endDate, "endDate") + 86_400_000 - 1;
  for (const record of value as Array<Record<string, unknown>>) {
    const dateMs = strictIsoTimestampMs(record.dateStart);
    if (!Number.isFinite(dateMs) || dateMs < startMs || dateMs > endMs) {
      throw new Error(
        "ConnectWise schedule entry is outside requested date range",
      );
    }
  }
}

function positiveId(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${label}`);
  }
}

function boundedPageSize(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 50) {
    throw new Error("Invalid page size");
  }
}

function targetedSearchPageSize(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 20) {
    throw new Error("Invalid targeted search page size");
  }
}

const SAFE_DOWNLOAD_MIME_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;

function downloadMimeType(contentType: string | null): string {
  const mimeType = (contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  return SAFE_DOWNLOAD_MIME_TYPE.test(mimeType)
    ? mimeType
    : "application/octet-stream";
}

function attachmentPayload(input: {
  filename: string;
  base64: string;
  mimeType: string;
}): { filename: string; fileContents: string; fileType: string } {
  if (!isConnectWiseImageMimeType(input.mimeType)) {
    throw new Error("Unsupported image type");
  }
  decodeConnectWiseImageBase64(input.base64, input.mimeType);
  if (
    typeof input.filename !== "string" ||
    input.filename.length < 1 ||
    input.filename.length > 200 ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._()\-]*\.[A-Za-z0-9]{1,10}$/.test(input.filename)
  ) {
    throw new Error("Invalid attachment filename");
  }
  return {
    filename: input.filename,
    fileContents: input.base64,
    fileType: input.mimeType,
  };
}

function conditionString(value: string): string {
  if (
    value.length < 1 ||
    value.length > 100 ||
    /[\u0000-\u001F\u007F]/.test(value)
  ) {
    throw new Error("Invalid search text");
  }
  return value.replaceAll("'", "''");
}

function ticketSearchString(value: string): string {
  if (/[\u0000-\u001F\u007F]/.test(value)) {
    throw new Error("Invalid ticket search text");
  }
  const normalized = value.trim();
  if (normalized.length < 2 || normalized.length > 100) {
    throw new Error("Invalid ticket search text");
  }
  return conditionString(normalized);
}

function targetedSearchTerm(value: string): string {
  const normalized = value.trim();
  if (
    normalized.length < 2 ||
    normalized.length > 100 ||
    /[%_]/.test(normalized)
  ) {
    throw new Error("Invalid targeted search text");
  }
  return normalized;
}

function targetedSearchString(value: string): string {
  return conditionString(targetedSearchTerm(value));
}

function agreementAdditionSearchConditions(filters: {
  productName?: string;
  dateFrom?: string;
  dateTo?: string;
}): string[] {
  const conditions: string[] = [];
  if (filters.productName !== undefined) {
    conditions.push(
      `product/name like '%${targetedSearchString(filters.productName)}%'`,
    );
  }

  const fromMs =
    filters.dateFrom === undefined
      ? undefined
      : isoDateToUtcMs(filters.dateFrom, "dateFrom");
  const toMs =
    filters.dateTo === undefined
      ? undefined
      : isoDateToUtcMs(filters.dateTo, "dateTo");
  if (fromMs !== undefined) {
    conditions.push(`effectiveDate >= [${filters.dateFrom}]`);
  }
  if (toMs !== undefined) {
    conditions.push(`effectiveDate <= [${filters.dateTo}T23:59:59]`);
  }
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new Error("dateFrom must not be after dateTo");
  }
  return conditions;
}

function unicodeCaseFold(value: string): string {
  // Uppercasing avoids context-sensitive lowercase mappings (for example,
  // Greek final sigma). NFC makes canonically equivalent names comparable.
  return value.normalize("NFC").toUpperCase().normalize("NFC");
}

// CW stores schedule and time entries as UTC ISO strings. Accept ISO 8601
// WITH an explicit zone offset and convert to UTC; a bare local time or bare
// UTC lets timezone shifts slip in silently (Luis hit exactly this: a 06:30Z
// recurring meeting landing at 2:30 AM local).
const ISO_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/;

function strictIsoTimestampMs(
  value: unknown,
  enforceMillisecondPrecision = true,
): number {
  if (typeof value !== "string" || value.length > 40) return Number.NaN;
  const match = ISO_OFFSET_RE.exec(value);
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const offsetHour = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinute = match[11] === undefined ? 0 : Number(match[11]);
  const fractionalSecond = match[7];
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth[month - 1]! ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    (fractionalSecond !== undefined &&
      enforceMillisecondPrecision &&
      fractionalSecond.length > 3) ||
    offsetHour > 14 ||
    offsetMinute > 59 ||
    (offsetHour === 14 && offsetMinute !== 0)
  ) {
    return Number.NaN;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : Number.NaN;
}

function toUtcIso(value: string, label: string): string {
  if (typeof value !== "string" || value.length < 10 || value.length > 40) {
    throw new Error(`Invalid ${label}`);
  }
  if (!ISO_OFFSET_RE.test(value)) {
    throw new ConnectWiseUserError("timezone_required");
  }
  // Preserve the fractional precision accepted by this bounded write input;
  // ConnectWise receives the value normalized to whole seconds below.
  const ms = strictIsoTimestampMs(value, false);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ${label}`);
  }
  // CW rejects fractional seconds on schedule/time entries; normalize to
  // second precision (new Date(ms).toISOString() yields .000Z).
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function assertBoundedEntryInterval(
  start: string,
  end: string,
  label: "schedule" | "time entry",
): void {
  const durationMs = Date.parse(end) - Date.parse(start);
  if (durationMs <= 0) {
    throw new Error(`${label} end must be after start`);
  }
  if (durationMs > MAX_SCHEDULE_OR_TIME_ENTRY_DURATION_MS) {
    throw new Error(`${label} duration must not exceed 24 hours`);
  }
}

export function createConnectWiseClient(
  credentials: ConnectWiseCredentials,
  dependencies: ConnectWiseClientDependencies = {},
): ConnectWiseClient {
  const fetcher = dependencies.fetcher ?? fetch;
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const log = dependencies.log ?? (() => {});
  const timeoutMs = dependencies.timeoutMs ?? 8_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new Error("Invalid ConnectWise timeout configuration");
  }
  const authorization = btoa(
    `${credentials.companyId}+${credentials.publicKey}:${credentials.privateKey}`,
  );

  function emitRequestLog(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    status: number | null,
    startedAtMs: number,
    outcome:
      | "success"
      | "unavailable"
      | "redirect_refused"
      | "upstream_error"
      | "indeterminate",
  ): void {
    try {
      log(
        JSON.stringify({
          event: "cw_request",
          method,
          status,
          latencyMs: Math.min(
            30_000,
            Math.max(0, Math.round(Date.now() - startedAtMs)),
          ),
          outcome,
        }),
      );
    } catch {
      // Request diagnostics are best-effort and must not alter the result.
    }
  }

  async function requestJson(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    query?: Readonly<Record<string, string | number>>,
    body?: unknown,
    maxBodyBytes?: number,
    overflowMessage?: string,
    validateResponse?: (value: unknown) => void | Promise<void>,
  ): Promise<unknown> {
    const url = new URL(`${credentials.apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, String(value));
    }
    const maxAttempts = method === "GET" ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let response: Response;
      const startedAtMs = Date.now();
      try {
        response = await fetcher(url, {
          method,
          // Workers only supports "follow" | "manual"; "error" throws
          // synchronously there, so redirects are refused explicitly below.
          redirect: "manual",
          headers: {
            Accept: "application/json",
            Authorization: `Basic ${authorization}`,
            clientId: credentials.clientId,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (attempt + 1 < maxAttempts) {
          emitRequestLog(method, null, startedAtMs, "unavailable");
          await sleep(100);
          continue;
        }
        emitRequestLog(method, null, startedAtMs, "unavailable");
        if (method === "POST" || method === "PATCH" || method === "DELETE") {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw new Error("ConnectWise request unavailable");
      }
      if (response.status >= 300 && response.status < 400) {
        await cancelResponseBody(response);
        emitRequestLog(
          method,
          response.status,
          startedAtMs,
          "redirect_refused",
        );
        if (method === "POST" || method === "PATCH" || method === "DELETE") {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw new ConnectWiseRedirectError(response.status);
      }
      if (
        method === "GET" &&
        [429, 502, 503, 504].includes(response.status) &&
        attempt + 1 < maxAttempts
      ) {
        await cancelResponseBody(response);
        emitRequestLog(method, response.status, startedAtMs, "upstream_error");
        await sleep(100);
        continue;
      }
      if (!response.ok) {
        await cancelResponseBody(response);
        emitRequestLog(method, response.status, startedAtMs, "upstream_error");
        if (
          (method === "POST" || method === "PATCH" || method === "DELETE") &&
          (response.status === 408 || response.status >= 500)
        ) {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw new ConnectWiseRequestError(response.status, {
          method,
          path,
        });
      }
      if (method !== "GET" && response.status === 202) {
        await cancelResponseBody(response);
        emitRequestLog(method, response.status, startedAtMs, "indeterminate");
        throw new ConnectWiseIndeterminateWriteError();
      }
      if (method === "DELETE") {
        await cancelResponseBody(response);
        emitRequestLog(method, response.status, startedAtMs, "success");
        return null;
      }
      let responseText: string;
      try {
        responseText = await readBoundedResponse(
          response,
          maxBodyBytes,
          overflowMessage,
        );
      } catch (error) {
        emitRequestLog(
          method,
          response.status,
          startedAtMs,
          method === "GET" ? "upstream_error" : "indeterminate",
        );
        if (method === "POST") {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw error;
      }
      if (!responseText) {
        emitRequestLog(
          method,
          response.status,
          startedAtMs,
          method === "GET" ? "upstream_error" : "indeterminate",
        );
        if (method === "POST") {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw new Error("Invalid ConnectWise response");
      }
      try {
        const parsed = JSON.parse(responseText) as unknown;
        await validateResponse?.(parsed);
        emitRequestLog(method, response.status, startedAtMs, "success");
        return parsed;
      } catch (error) {
        emitRequestLog(
          method,
          response.status,
          startedAtMs,
          method === "GET" ? "upstream_error" : "indeterminate",
        );
        if (method === "POST") {
          throw new ConnectWiseIndeterminateWriteError();
        }
        if (error instanceof SyntaxError) {
          throw new Error("Invalid ConnectWise response");
        }
        throw error;
      }
    }
    throw new Error("ConnectWise request unavailable");
  }

  async function requestBoundedList(
    path: string,
    query: Readonly<Record<string, string | number>>,
    maxItems: number,
    validateList?: (result: unknown) => void,
  ): Promise<unknown> {
    return requestJson(
      "GET",
      path,
      query,
      undefined,
      undefined,
      undefined,
      (result) => {
        if (!Array.isArray(result)) {
          throw new Error("Invalid ConnectWise list response");
        }
        if (result.length > maxItems) {
          throw new Error("ConnectWise response exceeded requested page size");
        }
        if (
          result.some(
            (item) =>
              item === null || typeof item !== "object" || Array.isArray(item),
          )
        ) {
          throw new Error("Invalid ConnectWise list response");
        }
        validateList?.(result);
      },
    );
  }

  function assertReferenceCollectionIdentities(records: unknown): void {
    if (
      !Array.isArray(records) ||
      records.some((record) => {
        if (!record || typeof record !== "object" || Array.isArray(record)) {
          return true;
        }
        const recordId = (record as Record<string, unknown>).id;
        return (
          typeof recordId !== "number" ||
          !Number.isSafeInteger(recordId) ||
          recordId <= 0
        );
      })
    ) {
      throw new Error("Invalid ConnectWise reference response");
    }
  }

  function mappedMemberId(operation: string): number {
    const memberId = credentials.memberId;
    if (memberId === undefined) {
      throw new Error(
        `ConnectWise profile is missing memberId; add it to enable ${operation}`,
      );
    }
    positiveId(memberId, "profile member ID");
    return memberId;
  }

  function verifiedRecordIdentity(
    record: unknown,
    expectedId: number,
    recordType: string,
  ): Record<string, unknown> {
    if (
      !record ||
      typeof record !== "object" ||
      Array.isArray(record) ||
      (record as Record<string, unknown>).id !== expectedId
    ) {
      throw new Error(`ConnectWise ${recordType} does not match requested ID`);
    }
    return record as Record<string, unknown>;
  }

  function verifiedCreatedRecord(record: unknown): Record<string, unknown> {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new ConnectWiseIndeterminateWriteError();
    }
    const created = record as Record<string, unknown>;
    if (
      typeof created.id !== "number" ||
      !Number.isSafeInteger(created.id) ||
      created.id <= 0
    ) {
      throw new ConnectWiseIndeterminateWriteError();
    }
    return created;
  }

  async function verifiedCreatedDocument(
    record: unknown,
    expectedRecordType: "Ticket" | "TimeEntry",
    expectedRecordId: number,
  ): Promise<Record<string, unknown>> {
    const created = verifiedCreatedRecord(record);
    assertOptionalCreatedValue(created, "recordType", expectedRecordType);
    assertOptionalCreatedValue(created, "recordId", expectedRecordId);
    const documentId = created.id as number;
    try {
      await requestJson(
        "GET",
        `/system/documents/${documentId}`,
        { fields: "id,recordType,recordId" },
        undefined,
        undefined,
        undefined,
        (confirmation) => {
          const document = verifiedRecordIdentity(
            confirmation,
            documentId,
            "document",
          );
          if (
            document.recordType !== expectedRecordType ||
            document.recordId !== expectedRecordId
          ) {
            throw new Error(
              "ConnectWise document is not associated with requested record",
            );
          }
        },
      );
    } catch {
      throw new ConnectWiseIndeterminateWriteError();
    }
    return created;
  }

  function assertOptionalCreatedValue(
    record: Record<string, unknown>,
    field: string,
    expected: unknown,
  ): void {
    if (record[field] !== undefined && record[field] !== expected) {
      throw new ConnectWiseIndeterminateWriteError();
    }
  }

  function assertOptionalCreatedReference(
    record: Record<string, unknown>,
    field: string,
    expectedId: number,
  ): void {
    const reference = record[field];
    if (reference === undefined) return;
    if (
      !reference ||
      typeof reference !== "object" ||
      Array.isArray(reference) ||
      (reference as Record<string, unknown>).id !== expectedId
    ) {
      throw new ConnectWiseIndeterminateWriteError();
    }
  }

  function verifiedCreatedServiceTicket(
    record: unknown,
    summary: string,
    references: Readonly<Record<string, number>>,
  ): Record<string, unknown> & { id: number } {
    const ticket = verifiedCreatedRecord(record);
    if (ticket.summary !== summary) {
      throw new ConnectWiseIndeterminateWriteError();
    }
    for (const [field, expectedId] of Object.entries(references)) {
      const reference = ticket[field];
      if (
        !reference ||
        typeof reference !== "object" ||
        Array.isArray(reference) ||
        (reference as Record<string, unknown>).id !== expectedId
      ) {
        throw new ConnectWiseIndeterminateWriteError();
      }
    }
    return ticket as Record<string, unknown> & { id: number };
  }

  function verifiedCreatedAgreementAddition(
    record: unknown,
    agreementId: number,
    productId: number,
  ): Record<string, unknown> {
    const addition = verifiedCreatedRecord(record);
    const product = addition.product;
    if (
      addition.agreementId !== agreementId ||
      !product ||
      typeof product !== "object" ||
      Array.isArray(product) ||
      (product as Record<string, unknown>).id !== productId
    ) {
      throw new ConnectWiseIndeterminateWriteError();
    }
    return addition;
  }

  function verifiedAgreementAdditionList(
    records: unknown,
    agreementId: number,
  ): Array<Record<string, unknown>> {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise agreement addition response");
    }
    return records.map((record) => {
      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        (record as Record<string, unknown>).agreementId !== agreementId
      ) {
        throw new Error(
          "ConnectWise addition is not associated with requested agreement",
        );
      }
      const { agreementId: _agreementId, ...item } = record as Record<
        string,
        unknown
      >;
      return item;
    });
  }

  function verifiedAgreementAdditionSummaryList(
    records: unknown,
    agreementId: number,
  ): Array<Record<string, unknown>> {
    const additions = verifiedAgreementAdditionList(records, agreementId);
    let totalExtendedPrice = 0;
    let totalCost = 0;
    for (const addition of additions) {
      const extendedPrice = addition.extPrice;
      const extendedCost = addition.extCost;
      if (
        typeof extendedPrice !== "number" ||
        !Number.isFinite(extendedPrice) ||
        typeof extendedCost !== "number" ||
        !Number.isFinite(extendedCost)
      ) {
        throw new Error(
          "ConnectWise agreement addition summary has invalid commercial fields",
        );
      }
      totalExtendedPrice += extendedPrice;
      totalCost += extendedCost;
      if (!Number.isFinite(totalExtendedPrice) || !Number.isFinite(totalCost)) {
        throw new Error(
          "ConnectWise agreement addition summary totals exceed numeric limits",
        );
      }
    }
    return additions.map(
      ({ id: _id, effectiveDate: _effectiveDate, ...addition }) => addition,
    );
  }

  function verifiedAgreementAdditionSearchList(
    records: unknown,
    agreementId: number,
    filters: {
      productName?: string;
      dateFrom?: string;
      dateTo?: string;
    },
  ): Array<Record<string, unknown>> {
    const additions = verifiedAgreementAdditionList(records, agreementId);
    const expectedProduct =
      filters.productName === undefined
        ? undefined
        : unicodeCaseFold(filters.productName.trim());
    const fromMs =
      filters.dateFrom === undefined
        ? undefined
        : isoDateToUtcMs(filters.dateFrom, "dateFrom");
    const toMs =
      filters.dateTo === undefined
        ? undefined
        : isoDateToUtcMs(filters.dateTo, "dateTo") + 86_400_000 - 1;

    for (const addition of additions) {
      if (expectedProduct !== undefined) {
        const product = addition.product;
        const name =
          product && typeof product === "object" && !Array.isArray(product)
            ? (product as Record<string, unknown>).name
            : undefined;
        if (
          typeof name !== "string" ||
          !unicodeCaseFold(name).includes(expectedProduct)
        ) {
          throw new Error(
            "ConnectWise addition does not match requested product",
          );
        }
      }
      if (fromMs !== undefined || toMs !== undefined) {
        const effectiveDate = addition.effectiveDate;
        if (typeof effectiveDate !== "string" || effectiveDate.length < 10) {
          throw new Error(
            "ConnectWise addition is outside requested effective date range",
          );
        }
        const isDateOnly = ISO_DATE.test(effectiveDate);
        const isOffsetDateTime =
          ISO_OFFSET_RE.test(effectiveDate) &&
          Number.isFinite(Date.parse(effectiveDate));
        if (!isDateOnly && !isOffsetDateTime) {
          throw new Error(
            "ConnectWise addition is outside requested effective date range",
          );
        }
        let effectiveMs: number;
        try {
          effectiveMs = isoDateToUtcMs(
            effectiveDate.slice(0, 10),
            "addition effectiveDate",
          );
        } catch {
          throw new Error(
            "ConnectWise addition is outside requested effective date range",
          );
        }
        if (
          (fromMs !== undefined && effectiveMs < fromMs) ||
          (toMs !== undefined && effectiveMs > toMs)
        ) {
          throw new Error(
            "ConnectWise addition is outside requested effective date range",
          );
        }
      }
    }
    return additions;
  }

  function assertMappedMember(
    record: unknown,
    memberId: number,
    referenceField = "member",
  ): void {
    if (!record || typeof record !== "object") {
      throw new Error("Invalid ConnectWise ownership response");
    }
    const member = (record as Record<string, unknown>)[referenceField];
    if (!member || typeof member !== "object") {
      throw new Error("ConnectWise record is not assigned to mapped member");
    }
    const recordMemberId = (member as Record<string, unknown>).id;
    if (recordMemberId !== memberId) {
      throw new Error("ConnectWise record is not assigned to mapped member");
    }
  }

  function assertMappedMemberList(
    records: unknown,
    memberId: number,
    referenceField = "member",
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise ownership response");
    }
    for (const record of records) {
      assertMappedMember(record, memberId, referenceField);
    }
  }

  function assertOpenTicketList(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise ticket response");
    }
    for (const record of records) {
      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        (record as Record<string, unknown>).closedFlag !== false
      ) {
        throw new Error("ConnectWise returned a non-open ticket");
      }
    }
  }

  function agreementAdditionEffectiveDateMs(value: unknown): number {
    if (typeof value !== "string") return Number.NaN;
    if (ISO_DATE.test(value)) {
      try {
        return isoDateToUtcMs(value, "agreement addition effective date");
      } catch {
        return Number.NaN;
      }
    }
    return strictIsoTimestampMs(value);
  }

  function assertRecentAgreementAdditionOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise agreement addition response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const addition =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>)
          : undefined;
      const timestamp = agreementAdditionEffectiveDateMs(
        addition?.effectiveDate,
      );
      const id = addition?.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise agreement additions are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRecentAgreementAdditionSummaryOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise agreement addition response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const addition =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>)
          : undefined;
      const timestamp = agreementAdditionEffectiveDateMs(
        addition?.effectiveDate,
      );
      const id = addition?.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise agreement addition summary is not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRecentTicketOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise ticket response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("ConnectWise tickets are not ordered recent-first");
      }
      const ticket = record as Record<string, unknown>;
      const info = ticket._info;
      const dateEntered =
        info && typeof info === "object" && !Array.isArray(info)
          ? (info as Record<string, unknown>).dateEntered
          : undefined;
      const timestamp = strictIsoTimestampMs(dateEntered);
      const id = ticket.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise tickets are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRecentTicketNoteOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise ticket note response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const note =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>)
          : undefined;
      const timestamp = strictIsoTimestampMs(note?.dateCreated);
      const id = note?.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise ticket notes are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRequestedTicketNoteVisibility(
    records: unknown,
    visibility: { includeInternal: boolean; includeExternal: boolean },
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise ticket note response");
    }
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise ticket note visibility response");
      }
      const note = record as Record<string, unknown>;
      const isInternal =
        note.internalFlag === true || note.internalAnalysisFlag === true;
      const isExternal =
        note.internalFlag === false &&
        note.internalAnalysisFlag === false &&
        note.externalFlag === true;
      if (
        (!visibility.includeInternal || !isInternal) &&
        (!visibility.includeExternal || !isExternal)
      ) {
        throw new Error(
          "ConnectWise ticket note does not match requested visibility",
        );
      }
    }
  }

  function assertRecentTimeEntryOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise time entry response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const entry =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>)
          : undefined;
      const timestamp = strictIsoTimestampMs(entry?.dateEntered);
      const id = entry?.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise time entries are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRecentTimeSheetOrder(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise timesheet response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const sheet =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>)
          : undefined;
      const timestamp = strictIsoTimestampMs(sheet?.dateStart);
      const id = sheet?.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise timesheets are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function assertRecentAgreementInvoiceList(
    records: unknown,
    agreementId: number,
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise invoice response");
    }
    let previousTimestamp = Number.POSITIVE_INFINITY;
    let previousId = Number.POSITIVE_INFINITY;
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise invoice response");
      }
      const invoice = record as Record<string, unknown>;
      const agreement = invoice.agreement;
      if (
        !agreement ||
        typeof agreement !== "object" ||
        Array.isArray(agreement) ||
        (agreement as Record<string, unknown>).id !== agreementId
      ) {
        throw new Error(
          "ConnectWise invoice is not associated with requested agreement",
        );
      }
      const timestamp = strictIsoTimestampMs(invoice.date);
      const id = invoice.id;
      if (
        !Number.isFinite(timestamp) ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        timestamp > previousTimestamp ||
        (timestamp === previousTimestamp && id >= previousId)
      ) {
        throw new Error(
          "ConnectWise invoices are not deterministically ordered recent-first",
        );
      }
      previousTimestamp = timestamp;
      previousId = id;
    }
  }

  function verifiedObjectScheduleEntryList(
    records: unknown,
    objectId: number,
    memberId: number,
  ): Array<Record<string, unknown>> {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise schedule entry response");
    }
    return records.map((record) => {
      assertMappedMember(record, memberId);
      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        (record as Record<string, unknown>).objectId !== objectId
      ) {
        throw new Error(
          "ConnectWise schedule entry is not associated with requested object",
        );
      }
      const { objectId: _objectId, ...item } = record as Record<
        string,
        unknown
      >;
      return item;
    });
  }

  function assertRequestedReferenceList(
    records: unknown,
    referenceField: "board" | "status",
    expectedId: number,
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise relationship response");
    }
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise relationship response");
      }
      const reference = (record as Record<string, unknown>)[referenceField];
      if (
        !reference ||
        typeof reference !== "object" ||
        Array.isArray(reference) ||
        (reference as Record<string, unknown>).id !== expectedId
      ) {
        throw new Error(
          `ConnectWise record does not match requested ${referenceField}`,
        );
      }
    }
  }

  function assertAscendingCatalogIds(
    records: unknown,
    resource:
      | "agreements"
      | "board statuses"
      | "board types"
      | "service boards"
      | "service statuses"
      | "service priorities"
      | "service sources"
      | "companies"
      | "configurations"
      | "contacts"
      | "documents"
      | "ticket tasks",
  ): void {
    if (!Array.isArray(records)) {
      throw new Error(`Invalid ConnectWise ${resource} response`);
    }
    let previousId = 0;
    for (const record of records) {
      const id =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>).id
          : undefined;
      if (
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= previousId
      ) {
        throw new Error(
          `ConnectWise ${resource} are not deterministically ordered by ID`,
        );
      }
      previousId = id;
    }
  }

  function assertTargetedNameList(records: unknown, searchText: string): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise targeted search response");
    }
    const expected = unicodeCaseFold(targetedSearchTerm(searchText));
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise targeted search response");
      }
      const name = (record as Record<string, unknown>).name;
      if (
        typeof name !== "string" ||
        !unicodeCaseFold(name).includes(expected)
      ) {
        throw new Error(
          "ConnectWise record does not match targeted name search",
        );
      }
    }
  }

  function assertAscendingMemberSearchIds(records: unknown): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise member search response");
    }
    let previousId = 0;
    for (const record of records) {
      const id =
        record && typeof record === "object" && !Array.isArray(record)
          ? (record as Record<string, unknown>).id
          : undefined;
      if (
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= previousId
      ) {
        throw new Error(
          "ConnectWise members are not deterministically ordered by ID",
        );
      }
      previousId = id;
    }
  }

  function assertTargetedTicketSummaryList(
    records: unknown,
    searchText: string,
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise targeted ticket search response");
    }
    const expected = unicodeCaseFold(searchText.trim());
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise targeted ticket search response");
      }
      const summary = (record as Record<string, unknown>).summary;
      if (
        typeof summary !== "string" ||
        !unicodeCaseFold(summary).includes(expected)
      ) {
        throw new Error(
          "ConnectWise record does not match targeted ticket search",
        );
      }
    }
  }

  function assertTargetedContactList(
    records: unknown,
    searchText: string,
  ): void {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise targeted contact search response");
    }
    const expected = unicodeCaseFold(targetedSearchTerm(searchText));
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise targeted contact search response");
      }
      const { name, email } = record as Record<string, unknown>;
      if (
        ![name, email].some(
          (value) =>
            typeof value === "string" &&
            unicodeCaseFold(value).includes(expected),
        )
      ) {
        throw new Error(
          "ConnectWise record does not match targeted contact search",
        );
      }
    }
  }

  function assertTicketRelationshipList(
    records: unknown,
    expectedTicketId: number,
    recordType: "note" | "task",
  ): void {
    if (
      !Array.isArray(records) ||
      records.some(
        (record) =>
          !record ||
          typeof record !== "object" ||
          Array.isArray(record) ||
          (record as Record<string, unknown>).ticketId !== expectedTicketId,
      )
    ) {
      throw new Error(
        `ConnectWise ${recordType} is not associated with requested ticket`,
      );
    }
  }

  function assertTicketTimeEntryRelationshipList(
    records: unknown,
    expectedTicketId: number,
  ): void {
    if (
      !Array.isArray(records) ||
      records.some(
        (record) =>
          !record ||
          typeof record !== "object" ||
          Array.isArray(record) ||
          (record as Record<string, unknown>).chargeToType !==
            "ServiceTicket" ||
          (record as Record<string, unknown>).chargeToId !== expectedTicketId,
      )
    ) {
      throw new Error(
        "ConnectWise time entry is not associated with requested ticket",
      );
    }
  }

  function verifiedDocumentList(
    records: unknown,
    expectedRecordType: string,
    expectedRecordId: number,
  ): Array<Record<string, unknown>> {
    if (!Array.isArray(records)) {
      throw new Error("Invalid ConnectWise document relationship response");
    }
    return records.map((record) => {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid ConnectWise document relationship response");
      }
      const item = record as Record<string, unknown>;
      if (
        item.recordType !== expectedRecordType ||
        item.recordId !== expectedRecordId
      ) {
        throw new Error(
          "ConnectWise document is not associated with requested record",
        );
      }
      const {
        recordType: _recordType,
        recordId: _recordId,
        ...projected
      } = item;
      return projected;
    });
  }

  async function assertTimeEntryOwnedByMappedMember(
    timeEntryId: number,
    operation: string,
  ): Promise<void> {
    const memberId = mappedMemberId(operation);
    const verifyOwnedEntry = (record: unknown): Record<string, unknown> => {
      const verified = verifiedRecordIdentity(
        record,
        timeEntryId,
        "time entry",
      );
      assertMappedMember(verified, memberId);
      return verified;
    };
    const entry = await requestJson(
      "GET",
      `/time/entries/${timeEntryId}`,
      { fields: "id,member" },
      undefined,
      undefined,
      undefined,
      (record) => {
        verifyOwnedEntry(record);
      },
    );
    verifyOwnedEntry(entry);
  }

  return {
    async getServiceTicket(ticketId: number): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      const ticket = await requestJson(
        "GET",
        `/service/tickets/${ticketId}`,
        { fields: SERVICE_TICKET_READ_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifiedRecordIdentity(record, ticketId, "service ticket");
        },
      );
      return verifiedRecordIdentity(ticket, ticketId, "service ticket");
    },

    async getServiceTicketStatus(ticketId: number): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      const ticket = await requestJson(
        "GET",
        `/service/tickets/${ticketId}`,
        { fields: SERVICE_TICKET_LOOKUP_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifiedRecordIdentity(record, ticketId, "service ticket");
        },
      );
      return verifiedRecordIdentity(ticket, ticketId, "service ticket");
    },

    async getCompanyDetails(companyId: number): Promise<unknown> {
      positiveId(companyId, "company ID");
      const company = await requestJson(
        "GET",
        `/company/companies/${companyId}`,
        { fields: COMPANY_SEARCH_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifiedRecordIdentity(record, companyId, "company");
        },
      );
      return verifiedRecordIdentity(company, companyId, "company");
    },

    async getContactDetails(contactId: number): Promise<unknown> {
      positiveId(contactId, "contact ID");
      const contact = await requestJson(
        "GET",
        `/company/contacts/${contactId}`,
        { fields: CONTACT_SEARCH_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifiedRecordIdentity(record, contactId, "contact");
        },
      );
      return verifiedRecordIdentity(contact, contactId, "contact");
    },

    async getTicketNotes(
      ticketId: number,
      pageSize: number,
      visibility: { includeInternal: boolean; includeExternal: boolean },
    ): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      boundedPageSize(pageSize);
      if (!visibility.includeInternal && !visibility.includeExternal) return [];

      const conditions = visibility.includeInternal
        ? visibility.includeExternal
          ? "(internalFlag=true OR internalAnalysisFlag=true OR externalFlag=true)"
          : "(internalFlag=true OR internalAnalysisFlag=true)"
        : "externalFlag=true AND internalFlag=false AND internalAnalysisFlag=false";
      const notes = await requestBoundedList(
        `/service/tickets/${ticketId}/notes`,
        {
          conditions,
          fields: SERVICE_TICKET_NOTE_RELATIONSHIP_FIELDS,
          pageSize,
          orderBy: "dateCreated desc,id desc",
        },
        pageSize,
        (records) => {
          assertRecentTicketNoteOrder(records);
          assertTicketRelationshipList(records, ticketId, "note");
          assertRequestedTicketNoteVisibility(records, visibility);
        },
      );
      return (notes as Array<Record<string, unknown>>)
        .map(({ ticketId: _ticketId, ...note }) => note)
        .reverse();
    },

    async getTicketAttachments(
      ticketId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      boundedPageSize(pageSize);
      const attachments = await requestBoundedList(
        "/system/documents",
        {
          recordType: "Ticket",
          recordId: ticketId,
          fields: TICKET_ATTACHMENT_RELATIONSHIP_FIELDS,
          orderBy: "id asc",
          pageSize,
        },
        pageSize,
        (records) => {
          verifiedDocumentList(records, "Ticket", ticketId);
          assertAscendingCatalogIds(records, "documents");
        },
      );
      return verifiedDocumentList(attachments, "Ticket", ticketId);
    },

    async getTicketAttachment(
      ticketId: number,
      documentId: number,
    ): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      positiveId(documentId, "document ID");
      const document = await requestJson(
        "GET",
        `/system/documents/${documentId}`,
        { fields: TICKET_ATTACHMENT_AUTHORIZATION_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          const verified = verifiedRecordIdentity(
            record,
            documentId,
            "document",
          );
          verifiedDocumentList([verified], "Ticket", ticketId);
        },
      );
      const verifiedDocument = verifiedRecordIdentity(
        document,
        documentId,
        "document",
      );
      return verifiedDocumentList([verifiedDocument], "Ticket", ticketId)[0];
    },

    async getTicketTasks(ticketId: number, pageSize: number): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      boundedPageSize(pageSize);
      const tasks = await requestBoundedList(
        `/service/tickets/${ticketId}/tasks`,
        {
          fields: TICKET_TASK_RELATIONSHIP_FIELDS,
          pageSize,
          orderBy: "id asc",
        },
        pageSize,
        (records) => {
          assertTicketRelationshipList(records, ticketId, "task");
          assertAscendingCatalogIds(records, "ticket tasks");
        },
      );
      return (tasks as Array<Record<string, unknown>>).map(
        ({ ticketId: _ticketId, ...task }) => task,
      );
    },

    async getTicketTimeEntries(
      ticketId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      boundedPageSize(pageSize);
      const entries = await requestBoundedList(
        "/time/entries",
        {
          conditions: `chargeToType='ServiceTicket' AND chargeToId=${ticketId}`,
          fields: TICKET_TIME_ENTRY_RELATIONSHIP_FIELDS,
          pageSize,
          orderBy: "dateEntered desc,id desc",
        },
        pageSize,
        (records) => {
          assertTicketTimeEntryRelationshipList(records, ticketId);
          assertRecentTimeEntryOrder(records);
        },
      );
      return (entries as Array<Record<string, unknown>>).map(
        ({
          dateEntered: _dateEntered,
          chargeToType: _chargeToType,
          chargeToId: _chargeToId,
          ...entry
        }) => entry,
      );
    },

    async createTicketNote(ticketId, input): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      const payload = {
        text: input.text,
        internalAnalysisFlag: input.internalOnly,
        externalFlag: !input.internalOnly,
        resolutionFlag: input.resolutionNote,
        issueFlag: input.issueNote,
        detailDescriptionFlag: false,
      };
      const created = verifiedCreatedRecord(
        await requestJson(
          "POST",
          `/service/tickets/${ticketId}/notes`,
          undefined,
          payload,
        ),
      );
      assertOptionalCreatedValue(created, "ticketId", ticketId);
      assertOptionalCreatedReference(created, "ticket", ticketId);
      return created;
    },

    async attachImageToTicket(ticketId, input): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      const payload = attachmentPayload(input);
      const created = await requestJson(
        "POST",
        `/service/tickets/${ticketId}/attachments`,
        undefined,
        payload,
        undefined,
        undefined,
        async (record) => {
          await verifiedCreatedDocument(record, "Ticket", ticketId);
        },
      );
      return verifiedCreatedRecord(created);
    },

    async attachImageToTimeEntry(timeEntryId, input): Promise<unknown> {
      positiveId(timeEntryId, "time entry ID");
      const payload = attachmentPayload(input);
      await assertTimeEntryOwnedByMappedMember(
        timeEntryId,
        "attach_image_to_time_entry",
      );
      const created = await requestJson(
        "POST",
        `/timeentries/${timeEntryId}/attachments`,
        undefined,
        payload,
        undefined,
        undefined,
        async (record) => {
          await verifiedCreatedDocument(record, "TimeEntry", timeEntryId);
        },
      );
      return verifiedCreatedRecord(created);
    },

    async getServiceBoards(): Promise<unknown> {
      return requestBoundedList(
        "/service/boards",
        {
          fields: SERVICE_BOARD_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "service boards");
        },
      );
    },

    async getBoardStatuses(boardId: number): Promise<unknown> {
      positiveId(boardId, "board ID");
      return requestBoundedList(
        `/service/boards/${boardId}/statuses`,
        {
          fields: BOARD_STATUS_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "board statuses");
        },
      );
    },

    async getBoardTypes(boardId: number): Promise<unknown> {
      positiveId(boardId, "board ID");
      return requestBoundedList(
        `/service/boards/${boardId}/types`,
        {
          fields: BOARD_TYPE_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "board types");
        },
      );
    },

    async listBoardTickets(
      boardId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(boardId, "board ID");
      boundedPageSize(pageSize);
      const result = await requestBoundedList(
        "/service/tickets",
        {
          conditions: `board/id=${boardId}`,
          fields: SERVICE_TICKET_READ_FIELDS,
          orderBy: "dateEntered desc,id desc",
          pageSize,
        },
        pageSize,
        (records) => {
          assertRequestedReferenceList(records, "board", boardId);
          assertRecentTicketOrder(records);
        },
      );
      return result;
    },

    async getServiceStatuses(): Promise<unknown> {
      return requestBoundedList(
        "/service/statuses",
        {
          fields: SERVICE_STATUS_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "service statuses");
        },
      );
    },

    async getServicePriorities(): Promise<unknown> {
      return requestBoundedList(
        "/service/priorities",
        {
          fields: SERVICE_PRIORITY_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "service priorities");
        },
      );
    },

    async getServiceSources(): Promise<unknown> {
      return requestBoundedList(
        "/service/sources",
        {
          fields: SERVICE_SOURCE_COLLECTION_FIELDS,
          orderBy: "id asc",
          pageSize: 50,
        },
        50,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertAscendingCatalogIds(records, "service sources");
        },
      );
    },

    async getMyMember(): Promise<unknown> {
      const memberId = mappedMemberId("get_my_member");
      const verifyMappedMember = (record: unknown): void => {
        if (
          !record ||
          typeof record !== "object" ||
          Array.isArray(record) ||
          (record as Record<string, unknown>).id !== memberId
        ) {
          throw new Error(
            "ConnectWise member response does not match mapped member",
          );
        }
      };
      const result = await requestJson(
        "GET",
        `/system/members/${memberId}`,
        { fields: MEMBER_DETAIL_FIELDS },
        undefined,
        undefined,
        undefined,
        verifyMappedMember,
      );
      verifyMappedMember(result);
      return result;
    },

    async searchMembers(query: string, pageSize: number): Promise<unknown> {
      const escaped = targetedSearchString(query);
      targetedSearchPageSize(pageSize);
      return requestBoundedList(
        "/system/members",
        {
          conditions: `name like '%${escaped}%'`,
          fields: MEMBER_SEARCH_FIELDS,
          orderBy: "id asc",
          pageSize,
        },
        pageSize,
        (result) => {
          assertTargetedNameList(result, query);
          assertAscendingMemberSearchIds(result);
        },
      );
    },

    async searchCompanies(query: string, pageSize: number): Promise<unknown> {
      targetedSearchPageSize(pageSize);
      const escaped = targetedSearchString(query);
      return requestBoundedList(
        "/company/companies",
        {
          conditions: `name like '%${escaped}%'`,
          fields: COMPANY_SEARCH_FIELDS,
          orderBy: "id asc",
          pageSize,
        },
        pageSize,
        (result) => {
          assertTargetedNameList(result, query);
          assertAscendingCatalogIds(result, "companies");
        },
      );
    },

    async searchContacts(query: string, pageSize: number): Promise<unknown> {
      targetedSearchPageSize(pageSize);
      const escaped = targetedSearchString(query);
      return requestBoundedList(
        "/company/contacts",
        {
          conditions: `(name like '%${escaped}%' OR email like '%${escaped}%')`,
          fields: CONTACT_SEARCH_FIELDS,
          orderBy: "id asc",
          pageSize,
        },
        pageSize,
        (result) => {
          assertTargetedContactList(result, query);
          assertAscendingCatalogIds(result, "contacts");
        },
      );
    },

    async listTimeEntries(pageSize: number): Promise<unknown> {
      boundedPageSize(pageSize);
      const memberId = mappedMemberId("list_time_entries");
      return requestBoundedList(
        "/time/entries",
        {
          conditions: `member/id=${memberId}`,
          fields: TIME_ENTRY_READ_FIELDS,
          orderBy: "dateEntered desc,id desc",
          pageSize,
        },
        pageSize,
        (result) => {
          assertMappedMemberList(result, memberId);
          assertRecentTimeEntryOrder(result);
        },
      );
    },

    async listScheduleEntries(pageSize: number): Promise<unknown> {
      boundedPageSize(pageSize);
      const memberId = mappedMemberId("list_schedule_entries");
      // CW rejects orderBy on /schedule/entries. Fetch the maximum bounded
      // candidate set, fail closed if it may be truncated, then impose a total
      // local order before slicing the caller's requested window.
      const entries = await requestBoundedList(
        "/schedule/entries",
        {
          conditions: `member/id=${memberId}`,
          fields: SCHEDULE_ENTRY_COLLECTION_FIELDS,
          pageSize: SCHEDULE_CANDIDATE_PAGE_SIZE,
        },
        SCHEDULE_CANDIDATE_PAGE_SIZE,
        (result) => {
          assertMappedMemberList(result, memberId);
          deterministicScheduleWindow(result, pageSize);
        },
      );
      return deterministicScheduleWindow(entries, pageSize);
    },

    async getTimeSheets(pageSize: number): Promise<unknown> {
      boundedPageSize(pageSize);
      const memberId = mappedMemberId("get_time_sheets");
      return requestBoundedList(
        "/time/sheets",
        {
          conditions: `member/id=${memberId}`,
          fields: TIME_SHEET_COLLECTION_FIELDS,
          orderBy: "dateStart desc,id desc",
          pageSize,
        },
        pageSize,
        (result) => {
          assertMappedMemberList(result, memberId);
          assertRecentTimeSheetOrder(result);
        },
      );
    },

    async downloadDocument(
      documentId: number,
    ): Promise<{ base64: string; mimeType: string; byteLength: number }> {
      positiveId(documentId, "document ID");
      const url = new URL(
        `${credentials.apiBaseUrl}/system/documents/${documentId}/download`,
      );
      const startedAtMs = Date.now();
      let response: Response;
      try {
        response = await fetcher(url, {
          method: "GET",
          redirect: "manual",
          headers: {
            Accept: "application/octet-stream",
            Authorization: `Basic ${authorization}`,
            clientId: credentials.clientId,
          },
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        emitRequestLog("GET", null, startedAtMs, "unavailable");
        throw new Error("ConnectWise request unavailable");
      }
      if (response.status >= 300 && response.status < 400) {
        await cancelResponseBody(response);
        emitRequestLog("GET", response.status, startedAtMs, "redirect_refused");
        throw new Error(
          `ConnectWise redirected the download (${response.status}); redirects are not followed`,
        );
      }
      if (!response.ok) {
        await cancelResponseBody(response);
        emitRequestLog("GET", response.status, startedAtMs, "upstream_error");
        throw new ConnectWiseDownloadError(response.status);
      }
      let bytes: Uint8Array;
      try {
        bytes = await readBoundedBytes(response, MAX_DOWNLOAD_BYTES);
      } catch (error) {
        emitRequestLog("GET", response.status, startedAtMs, "upstream_error");
        throw error;
      }
      emitRequestLog("GET", response.status, startedAtMs, "success");
      return {
        base64: bytesToBase64(bytes),
        mimeType: downloadMimeType(response.headers.get("Content-Type")),
        byteLength: bytes.byteLength,
      };
    },

    async uploadImageDocument(recordType, recordId, input): Promise<unknown> {
      positiveId(recordId, recordType + " record ID");
      if (recordType !== "Ticket" && recordType !== "TimeEntry") {
        throw new Error("Unsupported document record type");
      }
      if (!isConnectWiseImageMimeType(input.mimeType)) {
        throw new Error("Unsupported image MIME type");
      }
      const fileName = imageFileName(input.fileName, input.mimeType);
      const title = imageTitle(input.title, fileName);
      const bytes = decodeConnectWiseImageBase64(input.base64, input.mimeType);
      if (recordType === "TimeEntry") {
        await assertTimeEntryOwnedByMappedMember(
          recordId,
          "upload_connectwise_image",
        );
      }
      const body = new FormData();
      const fileBytes = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(fileBytes).set(bytes);
      body.append(
        "file",
        new Blob([fileBytes], { type: input.mimeType }),
        fileName,
      );
      body.append("recordId", String(recordId));
      body.append("recordType", recordType);
      body.append("title", title);
      body.append("privateFlag", String(input.privateFlag));

      const url = new URL(credentials.apiBaseUrl + "/system/documents");
      const startedAtMs = Date.now();
      let response: Response;
      try {
        response = await fetcher(url, {
          method: "POST",
          redirect: "manual",
          headers: {
            Accept: "application/json",
            Authorization: "Basic " + authorization,
            clientId: credentials.clientId,
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        emitRequestLog("POST", null, startedAtMs, "unavailable");
        throw new ConnectWiseIndeterminateWriteError();
      }
      if (response.status >= 300 && response.status < 400) {
        await cancelResponseBody(response);
        emitRequestLog(
          "POST",
          response.status,
          startedAtMs,
          "redirect_refused",
        );
        throw new ConnectWiseIndeterminateWriteError();
      }
      if (!response.ok) {
        await cancelResponseBody(response);
        emitRequestLog("POST", response.status, startedAtMs, "upstream_error");
        if (response.status === 408 || response.status >= 500) {
          throw new ConnectWiseIndeterminateWriteError();
        }
        throw new ConnectWiseRequestError(response.status, {
          method: "POST",
          path: "/system/documents",
        });
      }
      if (response.status === 202) {
        await cancelResponseBody(response);
        emitRequestLog("POST", response.status, startedAtMs, "indeterminate");
        throw new ConnectWiseIndeterminateWriteError();
      }
      try {
        const responseText = await readBoundedResponse(response);
        if (!responseText) {
          throw new ConnectWiseIndeterminateWriteError();
        }
        const created = await verifiedCreatedDocument(
          JSON.parse(responseText) as unknown,
          recordType,
          recordId,
        );
        emitRequestLog("POST", response.status, startedAtMs, "success");
        return created;
      } catch {
        emitRequestLog("POST", response.status, startedAtMs, "indeterminate");
        throw new ConnectWiseIndeterminateWriteError();
      }
    },

    async catalogGet(
      route: string,
      params: Record<string, string | number>,
    ): Promise<unknown> {
      const definition = CATALOG_ROUTES[route as CatalogRouteId];
      if (!definition) {
        throw new Error(`Unknown ConnectWise route: ${route}`);
      }
      const effectiveParams = { ...params };
      if (MEMBER_SCOPED_CATALOG_ROUTES.has(route as CatalogRouteId)) {
        const profileMemberId = mappedMemberId(route);
        if (
          effectiveParams.memberId !== undefined &&
          effectiveParams.memberId !== profileMemberId
        ) {
          throw new Error("Catalog memberId must match the mapped profile");
        }
        effectiveParams.memberId = profileMemberId;
      }
      for (const key of Object.keys(effectiveParams)) {
        if (!definition.allowed.includes(key)) {
          throw new Error(`Parameter ${key} is not allowed for route ${route}`);
        }
      }
      for (const key of definition.required) {
        const value = effectiveParams[key];
        if (value === undefined || value === "") {
          throw new Error(`Missing ${key}`);
        }
        if (CATALOG_ID_PARAMS.has(key)) {
          if (typeof value !== "number") {
            throw new Error(`Invalid ${key}`);
          }
          positiveId(value, key);
        } else if (typeof value !== "string") {
          throw new Error(`Invalid ${key}`);
        }
      }
      if (effectiveParams.pageSize !== undefined) {
        const catalogPageSize = Number(effectiveParams.pageSize);
        if (TARGETED_SEARCH_CATALOG_ROUTES.has(route as CatalogRouteId)) {
          targetedSearchPageSize(catalogPageSize);
        } else {
          boundedPageSize(catalogPageSize);
        }
      }
      for (const [key, value] of Object.entries(effectiveParams)) {
        if (typeof value === "string" && /[\u0000-\u001F\u007F]/.test(value)) {
          throw new Error(`Invalid ${key}`);
        }
      }
      const path = definition.path(effectiveParams);
      if (
        !/^\/[a-z0-9\-]+(\/[a-z0-9\-]+)*$/i.test(path) ||
        path.includes("//")
      ) {
        throw new Error("Invalid ConnectWise route");
      }
      const query = definition.query
        ? definition.query(effectiveParams)
        : { pageSize: effectiveParams.pageSize ?? 20 };
      const responsePageSize = Number(query.pageSize);
      if (TARGETED_SEARCH_CATALOG_ROUTES.has(route as CatalogRouteId)) {
        targetedSearchPageSize(responsePageSize);
      } else {
        boundedPageSize(responsePageSize);
      }
      const outputPageSize =
        route === "schedule.entries.byMember"
          ? Number(effectiveParams.pageSize ?? 20)
          : responsePageSize;
      const result = await requestBoundedList(
        path,
        query,
        responsePageSize,
        (records) => {
          if (
            route === "service.boards.statuses" ||
            route === "service.boards.types"
          ) {
            assertReferenceCollectionIdentities(records);
            assertAscendingCatalogIds(
              records,
              route === "service.boards.statuses"
                ? "board statuses"
                : "board types",
            );
          }
          if (route === "system.documents") {
            verifiedDocumentList(
              records,
              "Ticket",
              Number(effectiveParams.recordId),
            );
            assertAscendingCatalogIds(records, "documents");
          }
          if (MEMBER_SCOPED_CATALOG_ROUTES.has(route as CatalogRouteId)) {
            assertMappedMemberList(
              records,
              Number(effectiveParams.memberId),
              route === "service.tickets.byOwner" ? "owner" : "member",
            );
          }
          if (route === "time.entries.byMember") {
            assertRecentTimeEntryOrder(records);
          }
          if (
            route === "service.tickets.byOwner" &&
            effectiveParams.includeClosed !== "true"
          ) {
            assertOpenTicketList(records);
          }
          if (route === "service.tickets.byStatus") {
            assertRequestedReferenceList(
              records,
              "status",
              Number(effectiveParams.statusId),
            );
          }
          if (
            route === "service.tickets.byOwner" ||
            route === "service.tickets.byStatus"
          ) {
            assertRecentTicketOrder(records);
          }
          if (route === "company.configurations") {
            assertTargetedNameList(records, String(effectiveParams.query));
            assertAscendingCatalogIds(records, "configurations");
          }
          if (route === "finance.agreements.byName") {
            assertTargetedNameList(records, String(effectiveParams.name));
            assertAscendingCatalogIds(records, "agreements");
          }
          if (route === "schedule.entries.byMember") {
            if (
              effectiveParams.startDate !== undefined &&
              effectiveParams.endDate !== undefined
            ) {
              assertScheduleDateRange(
                records,
                String(effectiveParams.startDate),
                String(effectiveParams.endDate),
              );
            }
            deterministicScheduleWindow(records, outputPageSize);
          }
        },
      );
      if (route === "system.documents") {
        return verifiedDocumentList(
          result,
          "Ticket",
          Number(effectiveParams.recordId),
        );
      }
      if (route === "schedule.entries.byMember") {
        return deterministicScheduleWindow(result, outputPageSize);
      }
      return definition.transform ? definition.transform(result) : result;
    },

    async searchServiceTickets(
      searchText: string,
      pageSize: number,
    ): Promise<unknown> {
      targetedSearchPageSize(pageSize);
      const escaped = ticketSearchString(searchText);
      const result = await requestBoundedList(
        "/service/tickets",
        {
          conditions: `summary contains '${escaped}'`,
          fields: SERVICE_TICKET_READ_FIELDS,
          pageSize,
          orderBy: "dateEntered desc,id desc",
        },
        pageSize,
        (records) => {
          assertTargetedTicketSummaryList(records, searchText);
          assertRecentTicketOrder(records);
        },
      );
      return result;
    },

    async getAgreement(agreementId: number): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      const agreement = await requestJson(
        "GET",
        `/finance/agreements/${agreementId}`,
        { fields: AGREEMENT_COLLECTION_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifiedRecordIdentity(record, agreementId, "agreement");
        },
      );
      return verifiedRecordIdentity(agreement, agreementId, "agreement");
    },

    async getAgreementAdditions(
      agreementId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      boundedPageSize(pageSize);
      const additions = await requestBoundedList(
        `/finance/agreements/${agreementId}/additions`,
        {
          fields: AGREEMENT_ADDITION_COLLECTION_FIELDS,
          pageSize,
          orderBy: "effectiveDate desc,id desc",
        },
        pageSize,
        (records) => {
          verifiedAgreementAdditionList(records, agreementId);
          assertRecentAgreementAdditionOrder(records);
        },
      );
      return verifiedAgreementAdditionList(additions, agreementId);
    },

    async searchAgreementAdditions(
      agreementId: number,
      filters: {
        productName?: string;
        dateFrom?: string;
        dateTo?: string;
      },
      pageSize: number,
    ): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      boundedPageSize(pageSize);
      const conditions = agreementAdditionSearchConditions(filters);
      const additions = await requestBoundedList(
        `/finance/agreements/${agreementId}/additions`,
        {
          ...(conditions.length > 0
            ? { conditions: conditions.join(" and ") }
            : {}),
          fields: AGREEMENT_ADDITION_COLLECTION_FIELDS,
          pageSize,
          orderBy: "effectiveDate desc,id desc",
        },
        pageSize,
        (records) => {
          verifiedAgreementAdditionSearchList(records, agreementId, filters);
          assertRecentAgreementAdditionOrder(records);
        },
      );
      return verifiedAgreementAdditionSearchList(
        additions,
        agreementId,
        filters,
      );
    },

    async getAgreementAdditionSummary(
      agreementId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      boundedPageSize(pageSize);
      const additions = await requestBoundedList(
        `/finance/agreements/${agreementId}/additions`,
        {
          fields: AGREEMENT_ADDITION_SUMMARY_FIELDS,
          pageSize,
          orderBy: "effectiveDate desc,id desc",
        },
        pageSize,
        (records) => {
          verifiedAgreementAdditionSummaryList(records, agreementId);
          assertRecentAgreementAdditionSummaryOrder(records);
        },
      );
      return verifiedAgreementAdditionSummaryList(additions, agreementId);
    },

    async createAgreementAddition(agreementId, input): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      positiveId(input.productId, "product ID");
      const created = await requestJson(
        "POST",
        `/finance/agreements/${agreementId}/additions`,
        undefined,
        {
          product: { id: input.productId },
          quantity: input.quantity,
          unitPrice: input.unitPrice,
          effectiveDate: input.effectiveDate,
          billableOption: input.billableOption,
          ...(input.description ? { description: input.description } : {}),
        },
      );
      return verifiedCreatedAgreementAddition(
        created,
        agreementId,
        input.productId,
      );
    },

    async getRecentAgreementInvoices(
      agreementId: number,
      pageSize: number,
    ): Promise<unknown> {
      positiveId(agreementId, "agreement ID");
      boundedPageSize(pageSize);
      const invoices = (await requestBoundedList(
        "/finance/invoices",
        {
          conditions: `agreement/id=${agreementId}`,
          fields: AGREEMENT_INVOICE_COLLECTION_FIELDS,
          pageSize,
          orderBy: "date desc,id desc",
        },
        pageSize,
        (records) => {
          assertRecentAgreementInvoiceList(records, agreementId);
        },
      )) as Array<Record<string, unknown>>;
      return invoices.map((invoice) => {
        const { agreement: _agreement, ...item } = invoice;
        return item;
      });
    },

    async createServiceTicket(input): Promise<unknown> {
      positiveId(input.companyId, "company ID");
      const summary =
        typeof input.summary === "string" ? input.summary.trim() : "";
      if (summary.length < 1 || summary.length > 100) {
        throw new Error("summary is required (max 100 chars)");
      }
      const boardId = input.boardId ?? 32;
      const statusId = input.statusId ?? 547;
      const payload: Record<string, unknown> = {
        company: { id: input.companyId },
        summary,
        board: { id: boardId },
        status: { id: statusId },
      };
      if (input.contactId !== undefined) {
        positiveId(input.contactId, "contact ID");
        payload.contact = { id: input.contactId };
      }
      if (input.priorityId !== undefined) {
        positiveId(input.priorityId, "priority ID");
        payload.priority = { id: input.priorityId };
      }
      if (input.typeId !== undefined) {
        positiveId(input.typeId, "type ID");
        payload.type = { id: input.typeId };
      }
      if (input.ownerId !== undefined) {
        positiveId(input.ownerId, "owner ID");
        payload.owner = { id: input.ownerId };
      }
      const created = verifiedCreatedServiceTicket(
        await requestJson("POST", "/service/tickets", undefined, payload),
        summary,
        {
          company: input.companyId,
          board: boardId,
          status: statusId,
          ...(input.contactId !== undefined
            ? { contact: input.contactId }
            : {}),
          ...(input.priorityId !== undefined
            ? { priority: input.priorityId }
            : {}),
          ...(input.typeId !== undefined ? { type: input.typeId } : {}),
          ...(input.ownerId !== undefined ? { owner: input.ownerId } : {}),
        },
      );
      if (input.initialDescription !== undefined) {
        const text = input.initialDescription.trim();
        if (text.length > 0) {
          try {
            const createdNote = verifiedCreatedRecord(
              await requestJson(
                "POST",
                `/service/tickets/${created.id}/notes`,
                undefined,
                {
                  text,
                  detailDescriptionFlag: true,
                  internalAnalysisFlag: false,
                  resolutionFlag: false,
                  issueFlag: false,
                  externalFlag: true,
                },
              ),
            );
            assertOptionalCreatedValue(createdNote, "ticketId", created.id);
            assertOptionalCreatedReference(createdNote, "ticket", created.id);
          } catch {
            throw new ConnectWisePartialServiceTicketCreateError(created.id);
          }
        }
      }
      return created;
    },

    async updateServiceTicket(ticketId, input): Promise<unknown> {
      positiveId(ticketId, "service ticket ID");
      // Verify the exact source identity, then PATCH only caller-authorized fields.
      // A replacement PUT can blank every unpassed field on established tickets.
      const verifySourceTicket = (record: unknown): void => {
        verifiedRecordIdentity(record, ticketId, "service ticket");
      };
      const sourceTicket = await requestJson(
        "GET",
        `/service/tickets/${ticketId}`,
        { fields: SERVICE_TICKET_UPDATE_SOURCE_FIELDS },
        undefined,
        undefined,
        undefined,
        verifySourceTicket,
      );
      verifySourceTicket(sourceTicket);
      const operations: Array<{
        op: "replace";
        path: string;
        value: unknown;
      }> = [];
      const replace = (path: string, value: unknown) =>
        operations.push({ op: "replace", path, value });
      if (input.ownerId !== undefined) {
        positiveId(input.ownerId, "owner ID");
        replace("owner", { id: input.ownerId });
      }
      if (input.statusId !== undefined) {
        positiveId(input.statusId, "status ID");
        replace("status", { id: input.statusId });
      }
      if (input.boardId !== undefined) {
        positiveId(input.boardId, "board ID");
        replace("board", { id: input.boardId });
      }
      if (input.priorityId !== undefined) {
        positiveId(input.priorityId, "priority ID");
        replace("priority", { id: input.priorityId });
      }
      if (input.typeId !== undefined) {
        positiveId(input.typeId, "type ID");
        replace("type", { id: input.typeId });
      }
      if (input.summary !== undefined) {
        const summary = input.summary.trim();
        if (summary.length < 1 || summary.length > 100) {
          throw new Error("summary must be 1-100 chars");
        }
        replace("summary", summary);
      }
      if (input.contactId !== undefined) {
        positiveId(input.contactId, "contact ID");
        replace("contact", { id: input.contactId });
      }
      if (operations.length === 0) {
        throw new Error("at least one service ticket update field is required");
      }
      const confirmUpdate = (record: unknown): Record<string, unknown> => {
        const verified = verifiedRecordIdentity(
          record,
          ticketId,
          "service ticket",
        );
        const referenceId = (field: string): unknown => {
          const value = verified[field];
          return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>).id
            : undefined;
        };
        const confirmed =
          (input.ownerId === undefined ||
            referenceId("owner") === input.ownerId) &&
          (input.statusId === undefined ||
            referenceId("status") === input.statusId) &&
          (input.boardId === undefined ||
            referenceId("board") === input.boardId) &&
          (input.priorityId === undefined ||
            referenceId("priority") === input.priorityId) &&
          (input.typeId === undefined ||
            referenceId("type") === input.typeId) &&
          (input.summary === undefined ||
            verified.summary === input.summary.trim()) &&
          (input.contactId === undefined ||
            referenceId("contact") === input.contactId);
        if (!confirmed) {
          throw new Error(
            "ConnectWise service ticket update could not be confirmed",
          );
        }
        return verified;
      };
      const reconcile = async () => {
        try {
          const reconciled = await requestJson(
            "GET",
            `/service/tickets/${ticketId}`,
            { fields: SERVICE_TICKET_UPDATE_RESULT_FIELDS },
            undefined,
            undefined,
            undefined,
            (record) => {
              confirmUpdate(record);
            },
          );
          return confirmUpdate(reconciled);
        } catch {
          throw new ConnectWiseIndeterminateWriteError();
        }
      };

      let response: unknown;
      try {
        response = await requestJson(
          "PATCH",
          `/service/tickets/${ticketId}`,
          undefined,
          operations,
          undefined,
          undefined,
          (record) => {
            confirmUpdate(record);
          },
        );
      } catch (error) {
        if (
          error instanceof ConnectWiseRequestError &&
          error.status !== 408 &&
          error.status < 500
        ) {
          // Ordinary 4xx responses are explicit upstream rejections. A timeout
          // or 5xx can arrive after an intermediary accepted the PATCH.
          throw error;
        }
        // The request may have reached ConnectWise even if its response could
        // not be read. Confirm stored state before reporting an indeterminate
        // outcome that callers must not retry blindly.
        return reconcile();
      }
      try {
        return confirmUpdate(response);
      } catch {
        // A 2xx PATCH can carry an empty, stale, malformed, or misrouted body.
        // Re-read the requested ticket and verify every requested change.
        return reconcile();
      }
    },

    async createScheduleEntry(input): Promise<unknown> {
      const memberId = mappedMemberId("create_schedule_entry");
      const dateStart = toUtcIso(input.dateStart, "dateStart");
      const dateEnd = toUtcIso(input.dateEnd, "dateEnd");
      assertBoundedEntryInterval(dateStart, dateEnd, "schedule");
      const objectType = input.objectType ?? 4;
      if (input.objectId !== undefined) positiveId(input.objectId, "object ID");
      if (input.statusId !== undefined) {
        positiveId(input.statusId, "status ID");
      }
      if (objectType === 4 && input.objectId === undefined) {
        // CW requires objectId when the entry attaches to a service ticket.
        throw new Error(
          "objectId is required for a service schedule entry (objectType 4)",
        );
      }
      const payload: Record<string, unknown> = {
        member: { id: memberId },
        type: { id: objectType },
        status: { id: input.statusId ?? 1 },
        dateStart,
        dateEnd,
      };
      if (input.objectId !== undefined) payload.objectId = input.objectId;
      if (input.allowConflicts === true) {
        payload.allowScheduleConflictsFlag = true;
      }
      if (input.doneFlag === true) payload.doneFlag = true;
      if (input.name !== undefined && input.name.length > 0) {
        if (input.name.length > 500) throw new Error("name is too long");
        payload.name = input.name;
      }
      if (input.whereId !== undefined) {
        positiveId(input.whereId, "where ID");
        payload.where = { id: input.whereId };
      }
      const scheduleEntry = verifiedCreatedRecord(
        await requestJson("POST", "/schedule/entries", undefined, payload),
      );
      try {
        // Reject an explicitly contradictory receipt before using its ID for a
        // confirmation read. ConnectWise may omit these fields from a valid
        // create response, so omitted values are confirmed from stored state.
        assertOptionalCreatedReference(scheduleEntry, "member", memberId);
        assertOptionalCreatedValue(scheduleEntry, "dateStart", dateStart);
        assertOptionalCreatedValue(scheduleEntry, "dateEnd", dateEnd);
        if (input.objectId !== undefined) {
          assertOptionalCreatedValue(scheduleEntry, "objectId", input.objectId);
        }
        assertOptionalCreatedReference(scheduleEntry, "type", objectType);
        assertOptionalCreatedReference(
          scheduleEntry,
          "status",
          input.statusId ?? 1,
        );
      } catch {
        throw new ConnectWiseIndeterminateWriteError();
      }

      const entryId = scheduleEntry.id as number;
      const confirmCreatedEntry = (
        record: unknown,
      ): Record<string, unknown> => {
        const confirmed = verifiedRecordIdentity(
          record,
          entryId,
          "schedule entry",
        );
        assertMappedMember(confirmed, memberId);
        const referenceId = (field: string): unknown => {
          const value = confirmed[field];
          return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>).id
            : undefined;
        };
        const matches =
          confirmed.dateStart === dateStart &&
          confirmed.dateEnd === dateEnd &&
          (input.objectId === undefined
            ? confirmed.objectId === undefined || confirmed.objectId === null
            : confirmed.objectId === input.objectId) &&
          referenceId("type") === objectType &&
          referenceId("status") === (input.statusId ?? 1) &&
          confirmed.allowScheduleConflictsFlag ===
            (input.allowConflicts ?? false) &&
          confirmed.doneFlag === (input.doneFlag ?? false) &&
          (input.name === undefined || confirmed.name === input.name) &&
          (input.whereId === undefined ||
            referenceId("where") === input.whereId);
        if (!matches) {
          throw new Error(
            "ConnectWise created schedule entry could not be confirmed",
          );
        }
        return confirmed;
      };
      try {
        const confirmed = await requestJson(
          "GET",
          `/schedule/entries/${entryId}`,
          { fields: SCHEDULE_ENTRY_CREATE_RESULT_FIELDS },
          undefined,
          undefined,
          undefined,
          (record) => {
            confirmCreatedEntry(record);
          },
        );
        return confirmCreatedEntry(confirmed);
      } catch {
        throw new ConnectWiseIndeterminateWriteError();
      }
    },

    async updateScheduleEntry(entryId, input): Promise<unknown> {
      positiveId(entryId, "schedule entry ID");
      const memberId = mappedMemberId("update_schedule_entry");
      // Verify ownership with a minimal read, then PATCH only requested fields.
      // The current interval is also needed to validate one-sided date changes.
      // A replacement PUT can blank every unpassed field on established records.
      const verifyOwnedEntry = (record: unknown): Record<string, unknown> => {
        const verified = verifiedRecordIdentity(
          record,
          entryId,
          "schedule entry",
        );
        assertMappedMember(verified, memberId);
        return verified;
      };
      const sourceEntry = await requestJson(
        "GET",
        `/schedule/entries/${entryId}`,
        { fields: SCHEDULE_ENTRY_UPDATE_SOURCE_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifyOwnedEntry(record);
        },
      );
      const existing = verifyOwnedEntry(sourceEntry);
      const operations: Array<{
        op: "replace";
        path: string;
        value: unknown;
      }> = [];
      const desired: Record<string, unknown> = {};
      const updatesInterval =
        input.dateStart !== undefined || input.dateEnd !== undefined;
      const replace = (path: string, value: unknown) => {
        operations.push({ op: "replace", path, value });
        desired[path] = value;
      };
      if (updatesInterval) {
        const dateStart =
          input.dateStart !== undefined
            ? toUtcIso(input.dateStart, "dateStart")
            : toUtcIso(existing.dateStart as string, "stored dateStart");
        const dateEnd =
          input.dateEnd !== undefined
            ? toUtcIso(input.dateEnd, "dateEnd")
            : toUtcIso(existing.dateEnd as string, "stored dateEnd");
        assertBoundedEntryInterval(dateStart, dateEnd, "schedule");
        // Write the validated pair together. Sending only one endpoint would let
        // concurrent one-sided updates combine into an interval never validated
        // by either caller.
        replace("dateStart", dateStart);
        replace("dateEnd", dateEnd);
      }
      if (input.statusId !== undefined) {
        positiveId(input.statusId, "status ID");
        replace("status", { id: input.statusId });
      }
      if (input.doneFlag !== undefined) replace("doneFlag", input.doneFlag);
      if (input.name !== undefined) {
        if (input.name.length > 500) throw new Error("name is too long");
        replace("name", input.name);
      }
      if (input.allowConflicts !== undefined) {
        replace("allowScheduleConflictsFlag", input.allowConflicts);
      }
      if (input.whereId !== undefined) {
        positiveId(input.whereId, "where ID");
        replace("where", { id: input.whereId });
      }
      if (operations.length === 0) {
        throw new Error("at least one schedule update field is required");
      }
      const confirmUpdate = (record: unknown): Record<string, unknown> => {
        const verified = verifiedRecordIdentity(
          record,
          entryId,
          "schedule entry",
        );
        assertMappedMember(verified, memberId);
        const referenceId = (field: string): unknown => {
          const value = verified[field];
          return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>).id
            : undefined;
        };
        const confirmed =
          (!updatesInterval ||
            (verified.dateStart === desired.dateStart &&
              verified.dateEnd === desired.dateEnd)) &&
          (input.statusId === undefined ||
            referenceId("status") === input.statusId) &&
          (input.doneFlag === undefined ||
            verified.doneFlag === input.doneFlag) &&
          (input.name === undefined || verified.name === input.name) &&
          (input.allowConflicts === undefined ||
            verified.allowScheduleConflictsFlag === input.allowConflicts) &&
          (input.whereId === undefined ||
            referenceId("where") === input.whereId);
        if (!confirmed) {
          throw new Error("ConnectWise schedule update could not be confirmed");
        }
        return verified;
      };
      const reconcile = async () => {
        try {
          const reconciled = await requestJson(
            "GET",
            `/schedule/entries/${entryId}`,
            { fields: SCHEDULE_ENTRY_UPDATE_RESULT_FIELDS },
            undefined,
            undefined,
            undefined,
            (record) => {
              confirmUpdate(record);
            },
          );
          return confirmUpdate(reconciled);
        } catch {
          throw new ConnectWiseIndeterminateWriteError();
        }
      };

      let response: unknown;
      try {
        response = await requestJson(
          "PATCH",
          `/schedule/entries/${entryId}`,
          undefined,
          operations,
          undefined,
          undefined,
          (record) => {
            confirmUpdate(record);
          },
        );
      } catch (error) {
        if (
          error instanceof ConnectWiseRequestError &&
          error.status !== 408 &&
          error.status < 500
        ) {
          // Ordinary 4xx responses are explicit upstream rejections. A timeout
          // or 5xx can arrive after an intermediary accepted the PATCH.
          throw error;
        }
        // The request may have reached ConnectWise even if its response could
        // not be read. Confirm stored state before reporting an indeterminate
        // outcome that callers must not retry blindly.
        return reconcile();
      }
      try {
        return confirmUpdate(response);
      } catch {
        // A 2xx PATCH can still carry an empty, malformed, stale, or misrouted
        // body. Re-read the requested record and verify the requested changes.
        return reconcile();
      }
    },

    async deleteScheduleEntry(entryId): Promise<void> {
      positiveId(entryId, "schedule entry ID");
      const memberId = mappedMemberId("delete_schedule_entry");
      const verifyOwnedEntry = (record: unknown): Record<string, unknown> => {
        const verified = verifiedRecordIdentity(
          record,
          entryId,
          "schedule entry",
        );
        assertMappedMember(verified, memberId);
        return verified;
      };
      const sourceEntry = await requestJson(
        "GET",
        `/schedule/entries/${entryId}`,
        { fields: SCHEDULE_ENTRY_OWNERSHIP_FIELDS },
        undefined,
        undefined,
        undefined,
        (record) => {
          verifyOwnedEntry(record);
        },
      );
      verifyOwnedEntry(sourceEntry);
      await requestJson("DELETE", `/schedule/entries/${entryId}`);
      try {
        await requestJson(
          "GET",
          `/schedule/entries/${entryId}`,
          { fields: SCHEDULE_ENTRY_OWNERSHIP_FIELDS },
          undefined,
          undefined,
          undefined,
          (record) => {
            verifiedRecordIdentity(record, entryId, "schedule entry");
            throw new Error("ConnectWise schedule entry still exists");
          },
        );
      } catch (error) {
        if (
          error instanceof ConnectWiseRequestError &&
          error.status === 404 &&
          error.diagnostics?.method === "GET" &&
          error.diagnostics.path === `/schedule/entries/${entryId}`
        ) {
          return;
        }
        throw new ConnectWiseIndeterminateWriteError();
      }
      throw new ConnectWiseIndeterminateWriteError();
    },

    async openScheduleEntriesForObject(objectId): Promise<unknown[]> {
      positiveId(objectId, "object ID");
      const memberId = mappedMemberId("open_schedule_entries_for_object");
      const found = await requestBoundedList(
        "/schedule/entries",
        {
          conditions: `objectId=${objectId} and member/id=${memberId}`,
          fields: SCHEDULE_ENTRY_OBJECT_RELATIONSHIP_FIELDS,
          pageSize: 50,
        },
        50,
        (records) => {
          verifiedObjectScheduleEntryList(records, objectId, memberId);
        },
      );
      return verifiedObjectScheduleEntryList(found, objectId, memberId);
    },

    async createTimeEntry(input): Promise<unknown> {
      const memberId = credentials.memberId;
      if (memberId === undefined) {
        throw new Error(
          "ConnectWise profile is missing memberId; add it to enable create_time_entry",
        );
      }
      const timeStart = toUtcIso(input.timeStart, "timeStart");
      const timeEnd = toUtcIso(input.timeEnd, "timeEnd");
      assertBoundedEntryInterval(timeStart, timeEnd, "time entry");
      if (input.ticketId !== undefined) positiveId(input.ticketId, "ticket ID");
      if (input.chargeToId !== undefined) {
        positiveId(input.chargeToId, "chargeTo ID");
      }
      if (input.ticketId !== undefined && input.chargeToId !== undefined) {
        throw new Error("ticketId and chargeToId are mutually exclusive");
      }
      if (input.workTypeId !== undefined) {
        positiveId(input.workTypeId, "workType ID");
      }
      if (input.notes !== undefined && input.notes.length > 2000) {
        throw new Error("notes are too long");
      }
      if (input.ticketId !== undefined) {
        const ticketId = input.ticketId;
        const ticket = await requestJson(
          "GET",
          `/service/tickets/${ticketId}`,
          { fields: SERVICE_TICKET_LOOKUP_FIELDS },
          undefined,
          undefined,
          undefined,
          (record) => {
            verifiedRecordIdentity(record, ticketId, "service ticket");
          },
        );
        verifiedRecordIdentity(ticket, ticketId, "service ticket");
      }
      // Writing into a submitted timesheet fails server-side; fail fast with
      // a clear recall instruction instead of a generic CW error.
      const sheets = await requestBoundedList(
        "/time/sheets",
        {
          conditions: `member/id=${memberId} and status='PendingApproval'`,
          fields: TIME_SHEET_PENDING_FIELDS,
          pageSize: 1,
        },
        1,
        (records) => {
          assertReferenceCollectionIdentities(records);
          assertMappedMemberList(records, memberId);
          if (
            (records as Record<string, unknown>[]).some(
              (sheet) => sheet.status !== "PendingApproval",
            )
          ) {
            throw new Error("ConnectWise returned a non-pending timesheet");
          }
        },
      );
      if (Array.isArray(sheets) && sheets.length > 0) {
        throw new ConnectWiseUserError("timesheet_pending");
      }
      const payload: Record<string, unknown> = {
        member: { id: memberId },
        timeStart,
        timeEnd,
        billableOption: input.billableOption ?? "Billable",
      };
      if (input.ticketId !== undefined) payload.ticket = { id: input.ticketId };
      if (input.chargeToId !== undefined) {
        payload.chargeToId = input.chargeToId;
      }
      if (input.workTypeId !== undefined)
        payload.workType = { id: input.workTypeId };
      if (input.notes !== undefined && input.notes.length > 0) {
        payload.notes = input.notes;
      }
      const created = verifiedCreatedRecord(
        await requestJson("POST", "/time/entries", undefined, payload),
      );
      const expectedChargeToId = input.ticketId ?? input.chargeToId;
      const expectedChargeToType =
        input.ticketId !== undefined
          ? "ServiceTicket"
          : input.chargeToId !== undefined
            ? "ChargeCode"
            : undefined;
      try {
        // ConnectWise create receipts may omit fields. Reject contradictions in
        // the receipt, then confirm the persisted target from an exact-ID read.
        assertOptionalCreatedReference(created, "member", memberId);
        assertOptionalCreatedValue(created, "timeStart", timeStart);
        assertOptionalCreatedValue(created, "timeEnd", timeEnd);
        if (input.ticketId !== undefined) {
          assertOptionalCreatedReference(created, "ticket", input.ticketId);
        }
        if (expectedChargeToId !== undefined) {
          assertOptionalCreatedValue(created, "chargeToId", expectedChargeToId);
        }
        if (expectedChargeToType !== undefined) {
          assertOptionalCreatedValue(
            created,
            "chargeToType",
            expectedChargeToType,
          );
        }
        if (input.workTypeId !== undefined) {
          assertOptionalCreatedReference(created, "workType", input.workTypeId);
        }
        if (input.notes !== undefined && input.notes.length > 0) {
          assertOptionalCreatedValue(created, "notes", input.notes);
        }
        assertOptionalCreatedValue(
          created,
          "billableOption",
          input.billableOption ?? "Billable",
        );
      } catch {
        throw new ConnectWiseIndeterminateWriteError();
      }

      const entryId = created.id as number;
      const confirmCreatedEntry = (
        record: unknown,
      ): Record<string, unknown> => {
        const confirmed = verifiedRecordIdentity(record, entryId, "time entry");
        assertMappedMember(confirmed, memberId);
        const referenceId = (field: string): unknown => {
          const value = confirmed[field];
          return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>).id
            : undefined;
        };
        const matches =
          confirmed.timeStart === timeStart &&
          confirmed.timeEnd === timeEnd &&
          (expectedChargeToId === undefined ||
            (confirmed.chargeToId === expectedChargeToId &&
              confirmed.chargeToType === expectedChargeToType)) &&
          (input.workTypeId === undefined ||
            referenceId("workType") === input.workTypeId) &&
          (input.notes === undefined ||
            input.notes.length === 0 ||
            confirmed.notes === input.notes) &&
          confirmed.billableOption === (input.billableOption ?? "Billable");
        if (!matches) {
          throw new Error(
            "ConnectWise created time entry could not be confirmed",
          );
        }
        return confirmed;
      };
      try {
        const confirmed = await requestJson(
          "GET",
          `/time/entries/${entryId}`,
          { fields: TIME_ENTRY_CREATE_RESULT_FIELDS },
          undefined,
          undefined,
          undefined,
          (record) => {
            confirmCreatedEntry(record);
          },
        );
        return confirmCreatedEntry(confirmed);
      } catch {
        throw new ConnectWiseIndeterminateWriteError();
      }
    },
  };
}
