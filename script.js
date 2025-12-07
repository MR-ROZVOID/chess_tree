// Global Variables
var board = null;
var game = new Chess();
var $status = $('#statusMessage');
var $fen = $('#fen');
var $pgn = $('#pgn');

// Tree State
var nodeMap = {}; // Map<id, Node>
var rootNode = null;
var currentNode = null; // The node currently displayed on the board
var treeRoot = null; // The root of the hierarchy for D3
var isDragEnabled = false; // Drag toggle state
var isLineMode = false; // Auto-add nodes on move

// Engine
var stockfish = null;
var isEngineReady = false;

// --- Initialization ---

$(document).ready(function () {
    initGame();
    initEngine(); // Start loading engine
    setupEventHandlers();
});

function initEngine() {
    // Check if Stockfish global is available from the <script> tag
    if (typeof Stockfish === 'function') {
        Stockfish().then(sf => {
            stockfish = sf;

            // Add message listener
            stockfish.addMessageListener(function (line) {
                // console.log("Engine:", line);

                if (line === 'readyok') {
                    isEngineReady = true;
                    if ($('#evalScore').length) $('#evalScore').text("جاهز");
                }

                if (line.startsWith('info') && line.includes('score')) {
                    parseEval(line);
                }
            });

            stockfish.postMessage('uci');
            stockfish.postMessage('isready');

        }).catch(err => {
            console.error("Stockfish Init Error:", err);
            if ($('#evalScore').length) $('#evalScore').text("خطأ في التشغيل");
            $('#evaluationBox').show();
        });
    } else {
        console.warn("Stockfish lib not loaded yet. Retrying...");
        setTimeout(initEngine, 1000); // Retry loops if network is slow
    }
}

function parseEval(line) {
    // Extract score
    // Examples: 
    // info ... score cp 150 ... (White +1.50)
    // info ... score cp -50 ... (Black +0.50)
    // info ... score mate 3 ... (White mates in 3)

    var parts = line.split(' ');
    var scoreIndex = parts.indexOf('score');
    if (scoreIndex === -1) return;

    var type = parts[scoreIndex + 1]; // 'cp' or 'mate'
    var val = parseInt(parts[scoreIndex + 2]);

    // Adjust for side to move? 
    // Stockfish (UCI) usually reports score from the engine's perspective? 
    // Actually standard UCI 'score cp' is usually white-centric OR side-to-move centric depending on implementation.
    // Stockfish.js is usually side-to-move. Let's assume absolute centipawns for now and adjust if needed.
    // Wait, typical Stockfish reports score from the *side to move* perspective.
    // So if it's black's turn and score is +100, it means Black is winning by 1 pawn.
    // We want to display standard "+/-" where + is White, - is Black.

    var turn = game.turn(); // 'w' or 'b'
    var visualScore = "";

    if (type === 'cp') {
        var scoreNum = val;
        // If it's Black's turn, negate to get White-relative score
        if (turn === 'b') scoreNum = -scoreNum;

        var pawnScore = (scoreNum / 100).toFixed(2);
        visualScore = (scoreNum > 0 ? "+" : "") + pawnScore;
    } else if (type === 'mate') {
        var mateIn = val;
        // If it's Black's turn, negate
        // If val > 0, side to move mates. If val < 0, side to move gets mated.
        // We want "+" for White mates, "-" for Black mates.

        var absoluteMate = mateIn;
        if (turn === 'b') absoluteMate = -mateIn;

        visualScore = "Mate " + (absoluteMate > 0 ? "+" : "") + absoluteMate;
    }

    $('#evalScore').text(visualScore);
    $('#evaluationBox').show();

    // Color code
    var scoreVal = parseFloat(visualScore);
    if (visualScore.includes("Mate")) {
        $('#evalScore').css('color', visualScore.includes("+") ? '#4caf50' : '#f44336'); // Green/Red
    } else {
        if (scoreVal > 0.5) $('#evalScore').css('color', '#4caf50'); // White advantage
        else if (scoreVal < -0.5) $('#evalScore').css('color', '#f44336'); // Black advantage
        else $('#evalScore').css('color', '#ffa726'); // Drawish
    }
}

function updateEngineEval() {
    if (!stockfish || !isEngineReady) return;

    var fen = game.fen();
    stockfish.postMessage('stop'); // Stop previous search
    stockfish.postMessage('position fen ' + fen);
    stockfish.postMessage('go depth 15'); // Search to depth 15 (fast enough for web)
}


function initGame() {
    // 1. Initialize Chess Board
    var config = {
        draggable: true,
        position: 'start',
        pieceTheme: 'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png',
        onDragStart: onDragStart,
        onDrop: onDrop,
        onSnapEnd: onSnapEnd
    };
    board = Chessboard('myBoard', config);

    // 2. Load Tree from LocalStorage or Create New
    loadTree();

    // 3. Initial Render
    updateTreeUI();
    updateStatus("مرحباً! ابدأ بتحريك القطع أو حمل شجرة سابقة.");
}

function setupEventHandlers() {
    // Board Controls
    $('#btnResetBoard').on('click', function () {
        game.reset();
        board.start();
        currentNode = null; // Detached from tree interaction
        updateStatus("تم إعادة تعيين اللوحة.");
    });

    $('#btnFlipBoard').on('click', function () {
        board.flip();
    });

    $('#btnStepBack').on('click', function () {
        if (navIndex > 0) {
            game.undo();
            board.position(game.fen());
            navIndex--;
            updateEngineEval();
            updateStatus("تم التراجع.");
        }
    });

    $('#btnStepForward').on('click', function () {
        if (navIndex < navMoves.length) {
            var move = navMoves[navIndex];
            game.move(move);
            board.position(game.fen());
            navIndex++;
            updateEngineEval();
            updateStatus("تم التقدم.");
        }
    });

    // Tree Controls
    $('#btnAddNode').on('click', function () {
        addNodeToTree();
    });

    $('#btnNewTree').on('click', function () {
        if (confirm("هل أنت متأكد من إنشاء شجرة جديدة؟ سيتم فقدان البيانات غير المحفوظة.")) {
            resetTree();
        }
    });

    // Details Form
    $('#btnSaveDetails').on('click', function () {
        if (currentNode) {
            currentNode.name = $('#nodeTitle').val();
            currentNode.notes = $('#nodeNotes').val();
            updateTreeUI();
            saveTree();
            updateStatus("تم حفظ بيانات العقدة.");
        } else {
            alert("يرجى تحديد عقدة أولاً لحفظ التفاصيل.");
        }
    });

    // Delete Node
    $('#btnDeleteNode').on('click', function () {
        if (!currentNode) {
            alert("يرجى تحديد عقدة لحذفها.");
            return;
        }

        if (confirm("هل أنت متأكد من حذف هذه العقدة؟ سيتم حذف جميع الأوضاع المتفرعة منها أيضًا!")) {
            deleteNode(currentNode);
        }
    });

    // Import/Export
    $('#btnExport').on('click', exportTree);
    $('#btnImport').on('click', function () {
        $('#fileInput').click();
    });
    $('#fileInput').on('change', importTree);

    // Line Mode Toggle
    $('#btnLineMode').on('click', function () {
        isLineMode = !isLineMode;
        if (isLineMode) {
            lineBuffer = []; // Reset buffer
            $('#btnLineMode').removeClass('btn-secondary').addClass('btn-success');
            $('#btnLineMode').html('<i class="fa-solid fa-route"></i> الخط: مفعل');
            updateStatus("وضع الخط مفعل. العب عدة نقلات ثم اضغط 'أضف للشجرة' لدمجها في دائرة واحدة.");
        } else {
            $('#btnLineMode').removeClass('btn-success').addClass('btn-secondary');
            $('#btnLineMode').html('<i class="fa-solid fa-route"></i> الخط');
            updateStatus("تم إيقاف وضع الخط.");
        }
    });

    // Toggle Drag
    $('#btnToggleDrag').on('click', function () {
        isDragEnabled = !isDragEnabled;
        updateDragButtonState();
        updateTreeUI(); // Re-render to update cursors/behaviors
    });
}

function updateDragButtonState() {
    var btn = $('#btnToggleDrag');
    if (isDragEnabled) {
        btn.html('<i class="fa-solid fa-lock-open"></i> تحريك: مفعل');
        btn.removeClass('btn-outline').addClass('btn-primary');
        updateStatus("تم تفعيل تحريك العقد. يمكنك الآن سحب العقد لترتيبها.");
    } else {
        btn.html('<i class="fa-solid fa-lock"></i> تحريك: مقفل');
        btn.removeClass('btn-primary').addClass('btn-outline');
        updateStatus("تم قفل تحريك العقد.");
    }
}

// --- Chess Logic ---

function onDragStart(source, piece, position, orientation) {
    if (game.game_over()) return false;

    // only pick up pieces for the side to move
    if ((game.turn() === 'w' && piece.search(/^b/) !== -1) ||
        (game.turn() === 'b' && piece.search(/^w/) !== -1)) {
        return false;
    }
}

function onDrop(source, target) {
    // see if the move is legal
    var move = game.move({
        from: source,
        to: target,
        promotion: 'q'
    });

    // illegal move
    if (move === null) return 'snapback';

    if (isLineMode) {
        lineBuffer.push(move.san);
        updateStatus("جاري تسجيل الخط: " + lineBuffer.join(' '));
    } else {
        updateStatus("نقلة سليمة. اضغط 'أضف للشجرة' لحفظها.");
    }

    updateEngineEval();
}

function onSnapEnd() {
    board.position(game.fen());
}


function updateStatus(msg) {
    $status.text(msg);
}

// --- Tree Logic ---

function generateId() {
    return '_' + Math.random().toString(36).substr(2, 9);
}

function resetTree() {
    nodeMap = {};
    rootNode = null;
    treeRoot = null;
    currentNode = null;
    game.reset();
    board.start();
    saveTree();

    // Clear D3 container explicitly to avoid artifacts
    document.getElementById("treeContainer").innerHTML = "";
    svg = null;
    gContent = null;

    clearDetailsForm();
}

function addNodeToTree() {
    var fen = game.fen();

    // Determine Node Name
    var nodeName = "";
    if (isLineMode && lineBuffer.length > 0) {
        nodeName = lineBuffer.join(' ');
    } else {
        var moveHistory = game.history();
        nodeName = moveHistory.length > 0 ? moveHistory[moveHistory.length - 1] : "Start";
    }

    // 1. Check if this exact position is already a child of the current node
    if (currentNode && currentNode.children) {
        var existingChild = currentNode.children.find(c => c.fen === fen);

        // Check for duplicates
        if (existingChild) {
            selectNode(existingChild);
            updateStatus("هذه الوضعية موجودة بالفعل في هذا الفرع.");
            lineBuffer = [];
            return;
        }
    }

    // 2. Create Node
    var newNode = {
        id: generateId(),
        name: nodeName,
        fen: fen,
        notes: "",
        children: [],
        customValue: ""
    };

    // 3. Link to Parent
    if (!rootNode) {
        rootNode = newNode;
        treeRoot = rootNode;
    } else {
        if (!currentNode) {
            if (game.history().length === 0) return;
            currentNode = rootNode;
        }

        if (!currentNode.children) currentNode.children = [];
        currentNode.children.push(newNode);
    }

    // 4. Update State
    nodeMap[newNode.id] = newNode;
    selectNode(newNode);

    // Reset Line Buffer after adding
    if (isLineMode) {
        lineBuffer = [];
        updateStatus("تم إضافة الخط للشجرة!");
    } else {
        updateStatus("تم إضافة الوضعية للشجرة!");
    }

    saveTree();

    // Ensure UI update
    updateTreeUI();
}

function deleteNode(nodeToDelete) {
    if (!rootNode) return;

    if (nodeToDelete.id === rootNode.id) {
        resetTree();
        return;
    }

    // Helper to find parent
    function findParent(node, targetId) {
        if (!node.children) return null;
        for (let child of node.children) {
            if (child.id === targetId) return node;
            let found = findParent(child, targetId);
            if (found) return found;
        }
        return null;
    }

    let parent = findParent(rootNode, nodeToDelete.id);
    if (parent) {
        parent.children = parent.children.filter(c => c.id !== nodeToDelete.id);
        selectNode(parent);
        saveTree();
        updateTreeUI();
        updateStatus("تم حذف العقدة بنجاح.");
    } else {
        alert("خطأ: لم يتم العثور على العقدة الأب. قد تكون هناك مشكلة في البيانات.");
        console.error("Delete failed: Parent not found for node", nodeToDelete);
    }
}

// Navigation State
var navMoves = [];
var navIndex = 0; // Index of the next move to play (0 means at start)

function selectNode(d) {
    // If d matches existing D3 bind, use it to get parent info
    // If it is raw object, try to look it up in nodeMap if we maintain it? 
    // Actually, tree is re-rendered on structure change, so selection usually comes from click (D3 node).

    // However, when we addNode, we call selectNode with the raw new node object.
    // In that case, we can't easily walk up unless we have parent refs.
    // Let's rely on manually finding parent or D3 property.

    var node = d.data || d;
    currentNode = node;

    // Handle initial navigation setup
    // 1. Get Moves from Name
    var rawName = node.name || "";
    navMoves = [];
    if (rawName !== "Start" && rawName.trim().length > 0) {
        navMoves = rawName.trim().split(/\s+/);
    }
    navIndex = navMoves.length; // Default to End of sequence

    // 2. Identify Start FEN
    // If we have D3 parent
    if (d.parent) {
        game.load(d.parent.data.fen);
    }
    // If we manually linked parentObj (see loadTree)
    else if (node.parentObj) {
        game.load(node.parentObj.fen);
    }
    // Fallback: This usually happens on 'Reset' or 'Root' or first add.
    // If Root, start is standard start pos.
    else {
        // Assume Root or isolated
        if (node.id === rootNode.id) {
            game.reset();
        } else {
            // Can't find start state -> Just load end FEN and disable nav
            game.load(node.fen);
            navMoves = [];
        }
    }

    // 3. Replay history to current state
    // If we loaded parent FEN/Start, we now need to play the moves to get to current state.
    // DANGER: We must ensure we replay them so 'game' has history.

    // If we just loaded end FEN (fallback), we are done.
    // If we loaded start FEN, play moves:
    if (navMoves.length > 0) {
        // We are at start FEN (hopefully).
        // Try playing moves.
        for (var i = 0; i < navMoves.length; i++) {
            var m = navMoves[i];
            var result = game.move(m);
            if (!result) {
                // Formatting error or illegal?
                // Fallback -> Load final FEN
                console.warn("Could not replay move: " + m);
                game.load(node.fen);
                break;
            }
        }
    }

    // Ensure Board shows final position
    board.position(game.fen());

    $('#nodeTitle').val(node.name || "");
    $('#nodeNotes').val(node.notes || "");

    updateTreeUI();
    updateEngineEval();
}

function clearDetailsForm() {
    $('#nodeTitle').val('');
    $('#nodeNotes').val('');
}

// --- Persistence ---

// Helper to Recursively Link Parents after Parse
function linkParents(node) {
    if (!node.children) return;
    node.children.forEach(c => {
        c.parentObj = node; // Manual link
        linkParents(c);
    });
}

function saveTree() {
    if (!rootNode) {
        localStorage.removeItem('chessTreeData');
        return;
    }
    // Remove circular parentObj before saving
    var data = JSON.stringify(rootNode, function (key, value) {
        if (key === 'parentObj') return undefined;
        return value;
    });
    localStorage.setItem('chessTreeData', data);
}

function loadTree() {
    var data = localStorage.getItem('chessTreeData');
    if (data) {
        try {
            rootNode = JSON.parse(data);
            if (rootNode) {
                linkParents(rootNode);
                treeRoot = rootNode;
                selectNode(rootNode);
            }
        } catch (e) {
            console.error("Error loading tree", e);
        }
    }
}

function exportTree() {
    var dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(rootNode, (k, v) => k === 'parentObj' ? undefined : v));
    var downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", "chess_tree.json");
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
}

function importTree(event) {
    var reader = new FileReader();
    reader.onload = onReaderLoad;
    reader.readAsText(event.target.files[0]);
}

function onReaderLoad(event) {
    try {
        var obj = JSON.parse(event.target.result);
        rootNode = obj;
        linkParents(rootNode);
        treeRoot = rootNode;
        nodeMap = {};
        selectNode(rootNode);
        saveTree();
        updateTreeUI();
        updateStatus("تم استيراد الشجرة بنجاح.");
    } catch (e) {
        alert("خطأ في قراءة ملف JSON: " + e);
    }
}

// --- D3 Visualization ---

var svg, gContent;

function updateTreeUI() {
    var container = document.getElementById("treeContainer");
    var width = Math.max(container.clientWidth || 400, 400);
    var height = Math.max(container.clientHeight || 400, 400);

    // 1. Setup SVG only once
    var svgSelection = d3.select("#treeContainer").select("svg");
    if (svgSelection.empty()) {
        svg = d3.select("#treeContainer").append("svg")
            .attr("width", "100%")
            .attr("height", "100%")
            .call(d3.zoom().scaleExtent([0.5, 2]).on("zoom", function (event) {
                gContent.attr("transform", event.transform);
            }))
            .on("dblclick.zoom", null);

        gContent = svg.append("g")
            .attr("transform", "translate(50, 30)");

        // Setup simple arrow marker if desired, or keep it simple
    } else {
        svg = svgSelection;
        // gContent is already defined if svg exists
    }

    // Update Drag Cursor style globally on SVG
    svg.style("cursor", isDragEnabled ? "move" : "default");

    if (!rootNode) {
        gContent.selectAll("*").remove();
        return;
    }

    try {
        // D3 Tree Layout
        var treeLayout = d3.tree().size([height - 50, width - 100]);
        var root = d3.hierarchy(rootNode);
        treeLayout(root);

        // --- Custom Logic: Apply Manual Offsets Recursively ---
        function applyOffsets(node, parentDx, parentDy) {
            var myDx = (node.data.dx || 0);
            var myDy = (node.data.dy || 0);

            var totalDx = parentDx + myDx;
            var totalDy = parentDy + myDy;

            // X is vertical, Y is horizontal inside d3.tree() structure before projection
            // We use: .x(d => d.y).y(d => d.x) for projection
            // So visual X = d.y, visual Y = d.x.
            // Drag moves visual pixels. So we add directly to what becomes visual coords.

            node.y += totalDx;
            node.x += totalDy;

            if (node.children) {
                node.children.forEach(child => applyOffsets(child, totalDx, totalDy));
            }
        }

        applyOffsets(root, 0, 0);

        // Define Drag Behavior
        var drag = d3.drag()
            .filter(function () { return isDragEnabled; })
            .on("start", function (event, d) {
                if (!isDragEnabled) return;
                d3.select(this).raise().attr("stroke", "black");
            })
            .on("drag", function (event, d) {
                if (!isDragEnabled) return;
                d.data.dx = (d.data.dx || 0) + event.dx;
                d.data.dy = (d.data.dy || 0) + event.dy;
                // Live update without losing state
                updateTreeUI();
            })
            .on("end", function (event, d) {
                if (!isDragEnabled) return;
                saveTree();
            });

        // --- LINKS ---
        var links = gContent.selectAll(".link")
            .data(root.links(), function (d) { return d.target.data.id; }); // Key by target ID

        links.enter().append("path")
            .attr("class", "link")
            .merge(links) // Update existing + new
            .attr("d", d3.linkHorizontal()
                .x(d => d.y)
                .y(d => d.x)
            );

        links.exit().remove();

        // --- NODES ---
        var nodes = gContent.selectAll(".node")
            .data(root.descendants(), function (d) { return d.data.id; }); // Key by node ID

        var nodeEnter = nodes.enter().append("g")
            .attr("class", "node")
            .on("click", function (event, d) {
                if (event.defaultPrevented) return; // if drag happened
                selectNode(d.data);
                event.stopPropagation();
            })
            .on("dblclick", function (event, d) {
                event.stopPropagation();
                var currentVal = d.data.customValue || "";
                var newVal = prompt("أدخل الرقم لهذه العقدة (مثلاً 0.4):", currentVal);
                if (newVal !== null) {
                    d.data.customValue = newVal;
                    updateTreeUI();
                    saveTree();
                }
            })
            .call(drag);

        nodeEnter.append("circle").attr("r", 20);

        // Main Label (Move Name) - Centered inside
        nodeEnter.append("text")
            .attr("class", "node-label")
            .attr("dy", ".35em")
            .attr("x", 0)
            .style("text-anchor", "middle")
            .style("font-size", "12px")
            .style("fill", "#e0e0e0")
            .style("pointer-events", "none");

        // Custom Value (Under circle)
        nodeEnter.append("text")
            .attr("class", "node-value")
            .attr("dy", "35px")
            .attr("x", 0)
            .style("text-anchor", "middle")
            .style("font-size", "11px")
            .style("fill", "#26a69a")
            .style("font-weight", "bold");

        // Merge Enter + Update
        var nodeUpdate = nodeEnter.merge(nodes);

        nodeUpdate
            .attr("class", function (d) {
                return "node" + (d.data.id === (currentNode ? currentNode.id : '') ? " selected" : "");
            })
            .attr("transform", function (d) {
                return "translate(" + d.y + "," + d.x + ")";
            });

        nodeUpdate.select("circle")
            .style("cursor", isDragEnabled ? "move" : "pointer")
            .attr("r", 20); // Ensure update picks it up if data changes? (D3 usually handles static attrs in enter, but just in case)

        // Update Main Label
        nodeUpdate.select(".node-label")
            .text(function (d) { return d.data.name; })
            .attr("x", 0)
            .style("text-anchor", "middle")
            .style("fill", "#e0e0e0");

        // Update Custom Value
        nodeUpdate.select(".node-value") // Select by new class
            .text(function (d) {
                return d.data.customValue || "";
            });

        // Remove old node-index selection if it exists to clean up or just ignore it 
        // (Since we are replacing the append logic, the old class "node-index" won't exist on new nodes, 
        // but might on old ones if we didn't wipe DOM. Simplest is to select .node-value)

        nodes.exit().remove();

    } catch (e) {
        console.error("D3 Error:", e);
        // Don't nuke container on error, just log
    }
}
