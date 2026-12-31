// How much one sponsor's name on a bill counts: filing it (lead) 1, joint
// filing 0.75, a cosponsor's signature 0.2. Used by the network map's cluster
// names (network.js) and the District map's Focus score
// (public/tabs/districts.queries.js), so both read a member's record the same way.
const ROLE_WEIGHT = Object.freeze({ primary: 1, joint: 0.75, cosponsor: 0.2 });
const roleWeight = (role) => ROLE_WEIGHT[String(role || "").toLowerCase()] ?? ROLE_WEIGHT.cosponsor;

module.exports = { ROLE_WEIGHT, roleWeight };
