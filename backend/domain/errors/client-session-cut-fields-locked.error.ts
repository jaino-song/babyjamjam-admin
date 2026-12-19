export class ClientSessionCutFieldsLockedError extends Error {
    constructor() {
        super("Client session cut fields are locked");
        this.name = "ClientSessionCutFieldsLockedError";
    }
}
