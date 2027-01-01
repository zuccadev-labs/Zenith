// ─── Core ─────────────────────────────────────────────────────────────────────
export { Zenith } from "./core/Zenith.js";
export {
  ZenithError,
  ZenithErrorCode,
  ZenithMfaRequiredError,
  ZenithReauthRequiredError,
  ZenithDeviceKeyExpiredError,
  ZenithDeviceFlowError,
  ZenithCloudFunctionMissingError,
  ZenithProtectedFieldError,
} from "./core/ZenithError.js";
export type { ZenithDeviceFlowErrorKind } from "./core/ZenithError.js";
export type { ZenithSessionChange, ZenithSessionListener } from "./core/Zenith.js";
export { RESTController } from "./rest/RESTController.js";
export type { CaptchaOptions, RequestOptions } from "./rest/RESTController.js";
export type { ZenithConfig, ZenithContext } from "./types/ZenithConfig.js";
export { ZenithStorage, WebStorageAdapter, MemoryStorageAdapter, CookieStorageAdapter } from "./core/StorageController.js";
export type { StorageController, ZenithPersistence } from "./core/StorageController.js";

// ─── Data Objects ─────────────────────────────────────────────────────────────
export { ZenithObject } from "./objects/ZenithObject.js";
export type {
  ZenithACL,
  ZenithBytes,
  ZenithDate,
  ZenithFileValue,
  ZenithGeoPoint,
  ZenithIncluded,
  ZenithPointer,
  ZenithPolygon,
  ZenithRelation,
  ZenithRelationChange,
  ZenithServerFields,
} from "./types/fields.js";
export { ZenithUser } from "./objects/ZenithUser.js";
export { USERNAME_MAX, USERNAME_MIN, validateUsername } from "./core/username.js";
export type { ZenithUsernameCheck, ZenithUsernameRefusal } from "./core/username.js";
export type {
  ZenithMfaFactor,
  ZenithMfaLoginFactor,
  ZenithMfaStatus,
  ZenithPasskey,
  ZenithPasskeyAssertion,
  ZenithPasskeyOptions,
  ZenithCurrentSession,
  ZenithSessionInfo,
  ZenithSocialIdentity,
} from "./objects/ZenithUser.js";
export { ZenithQuery } from "./objects/ZenithQuery.js";
export { ZenithCloud } from "./objects/ZenithCloud.js";
export { ZenithFile, ZenithAPIKey } from "./objects/ZenithFile.js";
export type { ZenithFileInfo } from "./objects/ZenithFile.js";
export { ZenithUpload } from "./objects/ZenithUpload.js";
export type { ZenithUploadOptions } from "./objects/ZenithUpload.js";
export { ZenithAppConfig } from "./objects/ZenithAppConfig.js";
export { ZenithFlags } from "./objects/ZenithFlags.js";
export { ZenithTenantInvitations } from "./account/ZenithTenantInvitations.js";
export type { ZenithTenantInvitation } from "./account/ZenithTenantInvitations.js";

export { ZenithBatch } from "./objects/ZenithBatch.js";
export type { ZenithBatchRequest, ZenithBatchResult } from "./objects/ZenithBatch.js";
export { ZenithInstallation } from "./objects/ZenithInstallation.js";
export type { ZenithInstallationFields, ZenithInstallationObject } from "./objects/ZenithInstallation.js";
export { ZenithJobs } from "./objects/ZenithJobs.js";
export type { ZenithJobStatus } from "./objects/ZenithJobs.js";
export { ZenithTenantAdmin } from "./account/ZenithTenantAdmin.js";
export type {
  ZenithTenantMember,
  ZenithTenantPendingInvitation,
  ZenithTenantKey,
  ZenithLicense,
  ZenithUsage,
} from "./account/ZenithTenantAdmin.js";
export type { SendOptions } from "./rest/RESTController.js";

// ─── Search, GraphQL, workspaces, views, collaboration, blog and forum, agents ─
export { ZenithSearch } from "./features/ZenithSearch.js";
export type { ZenithSearchFilter, ZenithSearchCondition, ZenithSearchHit } from "./features/ZenithSearch.js";
export { ZenithGraphQL } from "./features/ZenithGraphQL.js";
export type { ZenithGraphQLError } from "./features/ZenithGraphQL.js";
export { ZenithWorkspaces } from "./features/ZenithWorkspaces.js";
export type { ZenithWorkspaceRole, ZenithWorkspaceMember, ZenithWorkspaceInvitation } from "./features/ZenithWorkspaces.js";
export { ZenithViews } from "./features/ZenithViews.js";
export type { ZenithView, ZenithViewInput } from "./features/ZenithViews.js";
export { ZenithCollaboration } from "./features/ZenithCollaboration.js";
export type {
  ZenithComment,
  ZenithNote,
  ZenithAttachment,
  ZenithTask,
  ZenithTaskInput,
  ZenithTaskStatus,
} from "./features/ZenithCollaboration.js";
export { ZenithBlog, ZenithForum } from "./features/ZenithBlogForum.js";
export type {
  ZenithBlogPost,
  ZenithBlogPostInput,
  ZenithForumCategory,
  ZenithForumThread,
  ZenithForumReply,
} from "./features/ZenithBlogForum.js";
export { ZenithAgents } from "./features/ZenithAgents.js";
export type { ZenithAgentMessage, ZenithAgentReply } from "./features/ZenithAgents.js";

// ─── Device flow (RFC 8628) and cookie sessions ──────────────────────────────
export {
  requestDeviceCode,
  pollDeviceToken,
  verifyDeviceCode,
  approveDevice,
  denyDevice,
  listDeviceKeys,
  revokeDeviceKey,
} from "./auth/ZenithDevice.js";
export type {
  ZenithDeviceCode,
  ZenithDeviceKeyGrant,
  ZenithDeviceRequest,
  ZenithDeviceKeyInfo,
  ZenithDeviceApproval,
  PollDeviceTokenOptions,
} from "./auth/ZenithDevice.js";
export { SESSION_KEY_ALG, SESSION_PROOF_CTX } from "./auth/sessionSigner.js";
export type { ZenithSessionSigner, ZenithSessionSignerSource } from "./auth/sessionSigner.js";

// ─── Real-time ────────────────────────────────────────────────────────────────
export {
  LiveQueryClient,
  ZenithLiveQueryClient,
  ZenithLiveQuerySubscription,
} from "./livequery/livequery.js";
export type { LiveQueryEvent, LiveQueryErrorCallback, SubscriptionCallback } from "./livequery/livequery.js";
export { ZenithChannel } from "./livequery/ZenithChannel.js";
export type { ChannelEvents, ChannelMember, ChannelSender } from "./livequery/ZenithChannel.js";

// ─── Media ────────────────────────────────────────────────────────────────────
export { ZenithMediaRoom } from "./media/media.js";
export type { MediaRoomOptions, MediaRoomRecording } from "./media/media.js";
export { registerMediaTransport } from "./media/transport.js";
export type {
  MediaE2EE,
  MediaKind,
  MediaQuality,
  MediaTransport,
  MediaTransportFactory,
  MediaTransportRequest,
} from "./media/transport.js";

// ─── End-to-end encryption keys ──────────────────────────────────────────────
export {
  ZenithE2EE,
  MemoryE2EEKeyStore,
  IndexedDBE2EEKeyStore,
  E2EE_ALGORITHMS,
  E2EE_POST_QUANTUM_KEY_BYTES,
} from "./e2ee/ZenithE2EE.js";
export type {
  E2EEAlgorithm,
  E2EEPostQuantumAlgorithm,
  E2EEPeerRawKey,
  E2EEPublicKey,
  E2EEPeerKey,
  E2EEDeviceKey,
  E2EEKeyStore,
  ZenithE2EEOptions,
  DeriveOptions,
} from "./e2ee/ZenithE2EE.js";

// ─── Business Logic (CRM / ERP) ──────────────────────────────────────────────
export { ZenithCRM } from "./crm/ZenithCRM.js";
export type {
  CRMContact,
  CRMLead,
  CRMDeal,
  CRMPointer,
  CRMAcl,
  CRMContactInput,
  CRMLeadInput,
  CRMDealInput,
  CRMListOptions,
  CRMListResult,
  LeadConvertResult,
  LeadQualifyResult,
  PipelineSummary,
} from "./crm/ZenithCRM.js";

export { ZenithERP } from "./erp/ZenithERP.js";
export type {
  ERPProduct,
  ERPOrder,
  ERPOrderLine,
  ERPInvoice,
  ERPInvoiceLine,
  ERPEmployee,
  ERPInventoryStock,
  ERPPointer,
  ERPListOptions,
  ERPListResult,
  FulfillOrderResult,
} from "./erp/ZenithERP.js";

// ─── Fase 2: Notifications / Favorites+Tags / Webhooks / CSV ─────────────────
export { ZenithNotifications } from "./notifications/ZenithNotifications.js";
export type { ZenithNotification } from "./notifications/ZenithNotifications.js";

export { ZenithFavoritesTags } from "./favtags/ZenithFavoritesTags.js";
export type { ZenithFavorite, ZenithTag, ZenithTagAssign } from "./favtags/ZenithFavoritesTags.js";

export { ZenithWebhooks } from "./webhooks/ZenithWebhooks.js";
export type { ZenithWebhook, ZenithWebhookAttempt, ZenithWebhookDelivery, ZenithWebhookMessage } from "./webhooks/ZenithWebhooks.js";

export { ZenithCSV } from "./automation/ZenithAutomationCSV.js";
export type { CSVImportResult, CSVSupportedClass } from "./automation/ZenithAutomationCSV.js";

// ─── Fase 3: Email / Calendar / Automation ───────────────────────────────────
export { ZenithEmail } from "./comms/ZenithEmailCalendar.js";
export type { EmailChannel, EmailChannelInput, EmailSyncResult, MessageThread, EmailMessage } from "./comms/ZenithEmailCalendar.js";

export { ZenithCalendar } from "./comms/ZenithEmailCalendar.js";
export type { CalendarChannel, CalendarChannelInput, CalendarSyncResult, CalendarEvent, CalendarSlot } from "./comms/ZenithEmailCalendar.js";

export { ZenithAutomation } from "./automation/ZenithAutomationCSV.js";
export type {
  AutomationRule, AutomationLog, AutoAction,
  AutoCondition, AutoConditionGroup, ActionType, ConditionOp,
} from "./automation/ZenithAutomationCSV.js";

// ─── React ───────────────────────────────────────────────────────────────────
// Exported as a subpath: @zuccadev-labs/zenith-client/react
// Usage: import { ZenithProvider, useZenithUser } from '@zuccadev-labs/zenith-client/react';
