import { KeycardUser, keycardUserBuilder, type UserBuilder } from "@keycardai/a2a";

class SubjectScopedKeycardUser extends KeycardUser {
  constructor(user: KeycardUser, private readonly subject: string) {
    super(user.accessToken);
  }

  override get userName(): string {
    return this.subject;
  }
}

const buildKeycardUser = keycardUserBuilder();

export const subjectScopedUserBuilder: UserBuilder = async (request) => {
  const user = await buildKeycardUser(request);
  if (!(user instanceof KeycardUser) || !user.accessToken.sub) {
    throw new Error("Expected a verified Keycard token subject");
  }
  return new SubjectScopedKeycardUser(user, user.accessToken.sub);
};
