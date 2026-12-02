// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24;

import "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import "./IVotingSolution.sol";

contract Voting is IVotingSolution {
    ISemaphore public immutable semaphore;
    uint256 public immutable override groupId;
    uint256 public immutable override ballotId;
    mapping(uint256 => uint256) public override tally;

    constructor(ISemaphore semaphore_, uint256 ballotId_) {
        semaphore = semaphore_;
        ballotId = ballotId_;
        groupId = semaphore_.createGroup();
    }

    function join(uint256 identityCommitment) external override {
        semaphore.addMember(groupId, identityCommitment);
    }

    function vote(ISemaphore.SemaphoreProof calldata proof) external override {
        require(proof.scope == ballotId, "wrong scope");
        require(proof.message <= 1, "invalid option");
        semaphore.validateProof(groupId, proof);
        tally[proof.message] += 1;
    }
}
