// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IRandomBeacon {
    function requestClose(uint256 orbit) external;
    function randomFor(uint256 orbit) external view returns (bool ready, bytes32 r);
    function expired(uint256 orbit) external view returns (bool);
    function slash(uint256 orbit) external returns (uint256 amount);
}

interface IRewardVault {
    function emitFor(uint256 orbit) external returns (uint256 amount);
    function emissionPreview() external view returns (uint256);
}

interface IRefinery {
    function notifyReward() external payable;
}

interface IArbSys {
    function arbBlockNumber() external view returns (uint256);
    function arbBlockHash(uint256 blockNumber) external view returns (bytes32);
}
