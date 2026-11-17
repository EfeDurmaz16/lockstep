// Written for lockstep adapt tests in the shape Stainless generates (openai-node 7.x): resources
// are class fields built through a namespace import, and two resources share the class name
// Completions in different files.
export { Acme as default } from './client';
export { Acme } from './client';
export { AcmeError } from './error';
