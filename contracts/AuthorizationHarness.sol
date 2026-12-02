// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import "./Pocket.sol";

// Local integration-test asset implementing the EIP-3009 transfer used by the QA fixture.
contract AuthorizationHarness is LabUSD {
    bytes32 constant TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => mapping(bytes32 => bool)) public used;

    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata sig
    ) external {
        require(
            block.timestamp > validAfter && block.timestamp < validBefore && !used[from][nonce], "invalid authorization"
        );
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Pocket Test USD"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        bytes32 digest = keccak256(
            abi.encodePacked(
                hex"1901", domain, keccak256(abi.encode(TYPEHASH, from, to, value, validAfter, validBefore, nonce))
            )
        );
        bytes32 r;
        bytes32 s;
        uint8 v;
        require(sig.length == 65);
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        require(from != address(0) && ecrecover(digest, v, r, s) == from, "bad signature");
        used[from][nonce] = true;
        _move(from, to, value);
    }
}
