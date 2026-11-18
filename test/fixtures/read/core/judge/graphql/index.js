// Synthetic. Every request is a GraphQL document sent to one endpoint.
const { gql, GraphQLClient } = require("graphql-request");
const client = new GraphQLClient("https://api.ledger.test/graphql");
exports.viewer = () => client.request(gql`query Viewer { viewer { id name } }`);
exports.issues = (first) => client.request(gql`query Issues($first: Int) { issues(first: $first) { nodes { id } } }`, { first });
