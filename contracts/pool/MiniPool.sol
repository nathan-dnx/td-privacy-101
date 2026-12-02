// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24;

import "./IMiniPool.sol";
import "./IncrementalMerkleTree.sol";
import "./IVerifier.sol";

interface IAssociationOracle {
    function isKnownAssociationRoot(bytes32 root) external view returns (bool);
}

contract MiniPool is IncrementalMerkleTree, IMiniPoolAssociation {
    uint256 public constant override DENOMINATION = 0.001 ether;

    IVerifier public immutable verifier;
    address public immutable associationOracle;
    address public immutable deployer;
    IVerifier public associationVerifier;

    mapping(bytes32 => bool) public override isSpent;

    constructor(IVerifier verifier_, address associationOracle_) IncrementalMerkleTree(20) {
        verifier = verifier_;
        associationOracle = associationOracle_;
        deployer = msg.sender;
    }

    function setAssociationVerifier(IVerifier associationVerifier_) external {
        require(msg.sender == deployer, "not deployer");
        associationVerifier = associationVerifier_;
    }

    function deposit(bytes32 commitment) external payable override {
        require(msg.value == DENOMINATION, "wrong denomination");
        uint32 leafIndex = _insert(commitment);
        emit Deposit(commitment, leafIndex, block.timestamp);
    }

    function withdraw(
        bytes calldata proof,
        bytes32 root,
        bytes32 nullifierHash,
        address payable recipient,
        address payable relayer,
        uint256 fee
    ) external override {
        require(fee <= DENOMINATION, "fee exceeds denomination");
        require(!isSpent[nullifierHash], "nullifier already spent");
        require(isKnownRoot(root), "unknown root");

        bytes32[] memory publicInputs = new bytes32[](5);
        publicInputs[0] = root;
        publicInputs[1] = nullifierHash;
        publicInputs[2] = bytes32(uint256(uint160(address(recipient))));
        publicInputs[3] = bytes32(uint256(uint160(address(relayer))));
        publicInputs[4] = bytes32(fee);

        require(verifier.verify(proof, publicInputs), "invalid proof");
        _finalizeWithdrawal(recipient, relayer, fee, nullifierHash);
    }

    function withdrawWithAssociation(
        bytes calldata proof,
        bytes32 root,
        bytes32 associationRoot,
        bytes32 nullifierHash,
        address payable recipient,
        address payable relayer,
        uint256 fee
    ) external override {
        require(address(associationVerifier) != address(0), "association verifier not set");
        require(fee <= DENOMINATION, "fee exceeds denomination");
        require(!isSpent[nullifierHash], "nullifier already spent");
        require(isKnownRoot(root), "unknown root");
        require(
            IAssociationOracle(associationOracle).isKnownAssociationRoot(associationRoot),
            "unknown association root"
        );

        bytes32[] memory publicInputs = new bytes32[](6);
        publicInputs[0] = root;
        publicInputs[1] = associationRoot;
        publicInputs[2] = nullifierHash;
        publicInputs[3] = bytes32(uint256(uint160(address(recipient))));
        publicInputs[4] = bytes32(uint256(uint160(address(relayer))));
        publicInputs[5] = bytes32(fee);

        require(associationVerifier.verify(proof, publicInputs), "invalid proof");
        _finalizeWithdrawal(recipient, relayer, fee, nullifierHash);
    }

    function _finalizeWithdrawal(
        address payable recipient,
        address payable relayer,
        uint256 fee,
        bytes32 nullifierHash
    ) internal {
        isSpent[nullifierHash] = true;

        uint256 payout = DENOMINATION - fee;
        if (payout > 0) {
            (bool ok, ) = recipient.call{value: payout}("");
            require(ok, "recipient transfer failed");
        }
        if (fee > 0) {
            (bool ok, ) = relayer.call{value: fee}("");
            require(ok, "relayer transfer failed");
        }
        emit Withdrawal(recipient, nullifierHash, relayer, fee);
    }
}
