/** A credential type: the token field is a secret (typeOptions.password). */
const helloApi = {
  apiVersion: 1,
  name: "helloApi",
  displayName: "Hello API",
  properties: [{ name: "token", displayName: "Token", type: "string", default: "", typeOptions: { password: true } }],
};

export default helloApi;
