// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface ICash {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

interface IPosition {
    function asset() external view returns (ICash);
    function delay() external view returns (uint256);
    function deposit(uint256) external;
    function withdraw(uint256) external;
    function value(address) external view returns (uint256);
    function readyAt(address) external view returns (uint256);
}

// Isolated teaching asset. Anyone may get test tokens. Never represents real USDC.
contract LabUSD is ICash {
    uint8 public constant decimals = 6;
    string public constant symbol = "labUSDC";
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 n) external {
        balanceOf[to] += n;
        emit Transfer(address(0), to, n);
    }

    function approve(address to, uint256 n) external returns (bool) {
        allowance[msg.sender][to] = n;
        return true;
    }

    function transfer(address to, uint256 n) external returns (bool) {
        _move(msg.sender, to, n);
        return true;
    }

    function transferFrom(address who, address to, uint256 n) external returns (bool) {
        allowance[who][msg.sender] -= n;
        _move(who, to, n);
        return true;
    }

    function _move(address from, address to, uint256 n) internal {
        require(to != address(0));
        balanceOf[from] -= n;
        balanceOf[to] += n;
        emit Transfer(from, to, n);
    }
}

// Fixed, simulated-term positions. A prefunded test treasury covers accrued demo interest.
contract LabPosition is IPosition {
    ICash public immutable asset;
    uint256 public immutable delay;
    uint256 public immutable annualBps;
    mapping(address => uint256) public readyAt;
    mapping(address => uint256) private principal;
    uint256 private totalPrincipal;
    mapping(address => uint256) private last;

    constructor(ICash token, uint256 lockTime, uint256 bps) {
        asset = token;
        delay = lockTime;
        annualBps = bps;
    }

    function rewardBudget() public view returns (uint256) {
        return asset.balanceOf(address(this)) - totalPrincipal;
    }

    function value(address who) public view returns (uint256) {
        uint256 accrued = principal[who] * annualBps * (block.timestamp - last[who]) / (365 days * 10000);
        uint256 rewards = rewardBudget();
        return principal[who] + (accrued < rewards ? accrued : rewards);
    }

    function deposit(uint256 n) external {
        require(n > 0);
        uint256 updated = value(msg.sender) + n;
        totalPrincipal = totalPrincipal - principal[msg.sender] + updated;
        principal[msg.sender] = updated;
        last[msg.sender] = block.timestamp;
        readyAt[msg.sender] = block.timestamp + delay;
        require(asset.transferFrom(msg.sender, address(this), n));
    }

    function withdraw(uint256 n) external {
        require(block.timestamp >= readyAt[msg.sender], "position locked");
        uint256 updated = value(msg.sender) - n;
        totalPrincipal = totalPrincipal - principal[msg.sender] + updated;
        principal[msg.sender] = updated;
        last[msg.sender] = block.timestamp;
        require(asset.transfer(msg.sender, n));
    }
}

contract Pocket {
    ICash public immutable asset;
    IPosition public immutable flexible;
    IPosition public immutable term;
    address public immutable owner;
    address public immutable billPayee;
    uint256 public billDue;
    uint256 public reserve;
    uint256 public scheduledAmount;
    bool public opened;

    struct Payment {
        address payee;
        uint256 amount;
        uint256 due;
        uint8 status;
    }
    mapping(bytes32 => Payment) public payments;
    bytes32[] public ids;

    function count() external view returns (uint256) {
        return ids.length;
    }
    mapping(bytes32 => uint256) public deposits;
    event ToppedUp(uint256 amount);
    event Opened(uint256 deposit, uint256 reserved, uint256 flexibleDeposit, uint256 termDeposit);
    event Sent(bytes32 indexed id, address indexed payee, uint256 amount, uint256 reserveUsed);
    event Scheduled(bytes32 indexed id, address indexed payee, uint256 amount, uint256 due);
    event Cancelled(bytes32 indexed id);
    event BillPaid(address indexed payee, uint256 amount);
    modifier onlyOwner() {
        require(msg.sender == owner, "owner only");
        _;
    }

    constructor(ICash token, IPosition liquidPosition, IPosition termPosition, address landlord) {
        require(address(liquidPosition.asset()) == address(token) && address(termPosition.asset()) == address(token));
        require(liquidPosition.delay() == 0 && termPosition.delay() > 0 && landlord != address(0));
        asset = token;
        flexible = liquidPosition;
        term = termPosition;
        owner = msg.sender;
        billPayee = landlord;
    }

    function open(uint256 deposit, uint256 bill, uint256 due, uint256 termAllocation) external onlyOwner {
        require(!opened && deposit > 0 && due > block.timestamp && bill + termAllocation <= deposit, "invalid plan");
        opened = true;
        billDue = due;
        reserve = bill;
        require(asset.transferFrom(owner, address(this), deposit));
        uint256 flex = deposit - bill - termAllocation;
        if (flex > 0) {
            require(asset.approve(address(flexible), flex));
            flexible.deposit(flex);
        }
        if (termAllocation > 0) {
            require(asset.approve(address(term), termAllocation));
            term.deposit(termAllocation);
        }
        emit Opened(deposit, bill, flex, termAllocation);
    }

    function topUp(bytes32 referenceId, uint256 n) external onlyOwner {
        require(opened && referenceId != 0 && deposits[referenceId] == 0 && n > 0, "invalid deposit");
        deposits[referenceId] = n;
        require(asset.transferFrom(owner, address(this), n));
        require(asset.approve(address(flexible), n));
        flexible.deposit(n);
        emit ToppedUp(n);
    }

    function balances()
        public
        view
        returns (uint256 cash, uint256 flex, uint256 locked, uint256 total, uint256 available)
    {
        cash = asset.balanceOf(address(this));
        flex = flexible.value(address(this));
        locked = term.value(address(this));
        total = cash + flex + locked;
        uint256 nowAssets = cash + flex + (block.timestamp >= term.readyAt(address(this)) ? locked : 0);
        uint256 afterBills = nowAssets > reserve ? nowAssets - reserve : 0;
        uint256 uncommitted = total > reserve + scheduledAmount ? total - reserve - scheduledAmount : 0;
        available = afterBills < uncommitted ? afterBills : uncommitted;
    }

    function _fresh(bytes32 id, address to, uint256 n) private view {
        require(
            opened && id != 0 && payments[id].status == 0 && n > 0 && to != address(0) && to != address(this)
                && to != address(term) && to != address(flexible) && to != address(asset),
            "invalid or used request"
        );
    }

    function send(bytes32 id, address to, uint256 n, uint256 maxReserveUse) external onlyOwner {
        _fresh(id, to, n);
        (,,,, uint256 available) = balances();
        uint256 use = n > available ? n - available : 0;
        require(use <= maxReserveUse && use <= reserve, "protected reserve");
        reserve -= use;
        (,,,, available) = balances();
        require(n <= available, "committed funds");
        ids.push(id);
        payments[id] = Payment(to, n, block.timestamp, 2);
        _pay(to, n);
        emit Sent(id, to, n, use);
    }

    function schedule(bytes32 id, address to, uint256 n) external onlyOwner {
        _fresh(id, to, n);
        (,,, uint256 total,) = balances();
        require(n <= total - reserve - scheduledAmount, "insufficient funds");
        uint256 due = term.readyAt(address(this));
        require(due > block.timestamp, "already liquid");
        ids.push(id);
        payments[id] = Payment(to, n, due, 1);
        scheduledAmount += n;
        emit Scheduled(id, to, n, due);
    }

    function cancel(bytes32 id) external onlyOwner {
        Payment storage p = payments[id];
        require(p.status == 1, "not pending");
        p.status = 3;
        scheduledAmount -= p.amount;
        emit Cancelled(id);
    }

    function execute(bytes32 id) external {
        Payment storage p = payments[id];
        require(p.status == 1 && block.timestamp >= p.due, "not due");
        p.status = 2;
        scheduledAmount -= p.amount;
        _pay(p.payee, p.amount);
        emit Sent(id, p.payee, p.amount, 0);
    }

    function payBill() external {
        require(reserve > 0 && block.timestamp >= billDue, "bill not due");
        uint256 n = reserve;
        reserve = 0;
        _pay(billPayee, n);
        emit BillPaid(billPayee, n);
    }

    function _pay(address to, uint256 n) private {
        uint256 cash = asset.balanceOf(address(this));
        // Raise enough cash to pay AND keep the remaining bill reserve liquid.
        uint256 required = n + reserve;
        if (required > cash) {
            uint256 gap = required - cash;
            uint256 flex = flexible.value(address(this));
            uint256 draw = gap < flex ? gap : flex;
            if (draw > 0) flexible.withdraw(draw);
            if (gap > draw) term.withdraw(gap - draw);
        }
        require(asset.transfer(to, n));
    }
}
