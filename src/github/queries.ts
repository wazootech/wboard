import { TEAM_FRAGMENT } from "@/github/client.ts";
import { SESSION_COMMITS } from "@/core/sessions.ts";

const PULL = `
  number url state isDraft reviewDecision headRefOid
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ${TEAM_FRAGMENT} } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  history: commits(last: ${SESSION_COMMITS}) { nodes { commit { message } } }`;

// IssueState and PullRequestState are different enums, so the issue's state needs its own name.
const COMMON = `
  number title url updatedAt
  repository { nameWithOwner databaseId }
  assignees(first: 10) { nodes { login databaseId } }
  labels(first: 20) { nodes { name } }`;

/** TASK_FIELDS selects what wboard reads from an issue or pull request. */
export const TASK_FIELDS = `
  __typename
  ... on Issue {
    ${COMMON}
    issueState: state
    closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { ${PULL} } }
  }
  ... on PullRequest { ${COMMON} ${PULL} }`;

/** SEARCH_QUERY reads one page of an issue and pull request search. */
export const SEARCH_QUERY = `
  query ($q: String!, $first: Int!, $after: String) {
    search(query: $q, type: ISSUE, first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${TASK_FIELDS} }
    }
  }`;

/** PROJECT_QUERY reads one page of an organization project's items. */
export const PROJECT_QUERY = `
  query ($org: String!, $number: Int!, $first: Int!, $after: String, $query: String, $status: String!, $priority: String!) {
    organization(login: $org) {
      projectV2(number: $number) {
        items(first: $first, after: $after, query: $query) {
          pageInfo { hasNextPage endCursor }
          nodes {
            updatedAt
            status: fieldValueByName(name: $status) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            priority: fieldValueByName(name: $priority) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            content { ${TASK_FIELDS} }
          }
        }
      }
    }
  }`;
