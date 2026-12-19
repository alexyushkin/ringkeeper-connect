// Exposes a small, typed API to the window. No Node access leaks through.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type ApiMethod, type AppState, type RingkeeperApi } from "../shared/api.js";

const call =
  (method: ApiMethod) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(IPC.call, method, args);

const api: RingkeeperApi = {
  getState: () => ipcRenderer.invoke(IPC.state),
  addClient: call("addClient") as RingkeeperApi["addClient"],
  renameClient: call("renameClient") as RingkeeperApi["renameClient"],
  setClientPinned: call("setClientPinned") as RingkeeperApi["setClientPinned"],
  setClientArchived: call("setClientArchived") as RingkeeperApi["setClientArchived"],
  saveCopy: call("saveCopy") as RingkeeperApi["saveCopy"],
  sendToRingkeeper: call("sendToRingkeeper") as RingkeeperApi["sendToRingkeeper"],
  chooseCopy: call("chooseCopy") as RingkeeperApi["chooseCopy"],
  previewCopy: call("previewCopy") as RingkeeperApi["previewCopy"],
  importCopy: call("importCopy") as RingkeeperApi["importCopy"],
  cancelCopy: call("cancelCopy") as RingkeeperApi["cancelCopy"],
  setClientGuard: call("setClientGuard") as RingkeeperApi["setClientGuard"],
  setClientUseWithoutSwitching: call("setClientUseWithoutSwitching") as RingkeeperApi["setClientUseWithoutSwitching"],
  clientActivity: call("clientActivity") as RingkeeperApi["clientActivity"],
  removeClient: call("removeClient") as RingkeeperApi["removeClient"],
  setActiveClient: call("setActiveClient") as RingkeeperApi["setActiveClient"],
  addConnection: call("addConnection") as RingkeeperApi["addConnection"],
  updateConnection: call("updateConnection") as RingkeeperApi["updateConnection"],
  removeConnection: call("removeConnection") as RingkeeperApi["removeConnection"],
  cloneConnection: call("cloneConnection") as RingkeeperApi["cloneConnection"],
  moveConnection: call("moveConnection") as RingkeeperApi["moveConnection"],
  connectionActions: call("connectionActions") as RingkeeperApi["connectionActions"],
  setConnectionActions: call("setConnectionActions") as RingkeeperApi["setConnectionActions"],
  setConnectionOff: call("setConnectionOff") as RingkeeperApi["setConnectionOff"],
  setConnectionNever: call("setConnectionNever") as RingkeeperApi["setConnectionNever"],
  acceptOutsideChange: call("acceptOutsideChange") as RingkeeperApi["acceptOutsideChange"],
  setConnectionEnvironment: call("setConnectionEnvironment") as RingkeeperApi["setConnectionEnvironment"],
  boardSettings: call("boardSettings") as RingkeeperApi["boardSettings"],
  setBoard: call("setBoard") as RingkeeperApi["setBoard"],
  removeBoard: call("removeBoard") as RingkeeperApi["removeBoard"],
  updateSettings: call("updateSettings") as RingkeeperApi["updateSettings"],
  scanApps: call("scanApps") as RingkeeperApi["scanApps"],
  runSetup: call("runSetup") as RingkeeperApi["runSetup"],
  skipSetup: call("skipSetup") as RingkeeperApi["skipSetup"],
  connectApp: call("connectApp") as RingkeeperApi["connectApp"],
  moveFound: call("moveFound") as RingkeeperApi["moveFound"],
  leaveFound: call("leaveFound") as RingkeeperApi["leaveFound"],
  restoreApps: call("restoreApps") as RingkeeperApi["restoreApps"],
  fixApp: call("fixApp") as RingkeeperApi["fixApp"],
  showAppSettingsFile: call("showAppSettingsFile") as RingkeeperApi["showAppSettingsFile"],
  catalogServices: call("catalogServices") as RingkeeperApi["catalogServices"],
  addFromCatalog: call("addFromCatalog") as RingkeeperApi["addFromCatalog"],
  signIn: call("signIn") as RingkeeperApi["signIn"],
  editBuiltIn: call("editBuiltIn") as RingkeeperApi["editBuiltIn"],
  switchToGoogleOwn: call("switchToGoogleOwn") as RingkeeperApi["switchToGoogleOwn"],
  signInTogether: call("signInTogether") as RingkeeperApi["signInTogether"],
  testKey: call("testKey") as RingkeeperApi["testKey"],
  listOwnApps: call("listOwnApps") as RingkeeperApi["listOwnApps"],
  addOwnApp: call("addOwnApp") as RingkeeperApi["addOwnApp"],
  updateOwnApp: call("updateOwnApp") as RingkeeperApi["updateOwnApp"],
  removeOwnApp: call("removeOwnApp") as RingkeeperApi["removeOwnApp"],
  cancelSignIn: call("cancelSignIn") as RingkeeperApi["cancelSignIn"],
  socialAccounts: call("socialAccounts") as RingkeeperApi["socialAccounts"],
  socialSignIn: call("socialSignIn") as RingkeeperApi["socialSignIn"],
  socialSetBluesky: call("socialSetBluesky") as RingkeeperApi["socialSetBluesky"],
  socialRemove: call("socialRemove") as RingkeeperApi["socialRemove"],
  openLink: call("openLink") as RingkeeperApi["openLink"],
  requestTool: call("requestTool") as RingkeeperApi["requestTool"],
  dismissPendingTool: call("dismissPendingTool") as RingkeeperApi["dismissPendingTool"],
  answerToolFeedback: call("answerToolFeedback") as RingkeeperApi["answerToolFeedback"],
  supportDetails: call("supportDetails") as RingkeeperApi["supportDetails"],
  copyText: call("copyText") as RingkeeperApi["copyText"],
  emailSupport: call("emailSupport") as RingkeeperApi["emailSupport"],
  restartToUpdate: call("restartToUpdate") as RingkeeperApi["restartToUpdate"],
  checkForUpdates: call("checkForUpdates") as RingkeeperApi["checkForUpdates"],
  onSignInLink: (listener) => {
    const handler = (_e: unknown, url: string) => listener(url);
    ipcRenderer.on(IPC.signInLink, handler);
    return () => ipcRenderer.removeListener(IPC.signInLink, handler);
  },
  onStateChanged: (listener) => {
    const handler = (_e: unknown, state: AppState) => listener(state);
    ipcRenderer.on(IPC.state, handler);
    return () => ipcRenderer.removeListener(IPC.state, handler);
  },
};

contextBridge.exposeInMainWorld("ringkeeper", api);
