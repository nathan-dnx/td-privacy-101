use poseidon::poseidon::bn254::{hash_1, hash_2};

global LEVELS: u32 = 20;

/// Root of the Merkle tree containing `leaf` at position `index`.
/// siblings[i] is the sibling of the node at level i (level 0 = leaves).
fn compute_root(leaf: Field, siblings: [Field; LEVELS], index: Field) -> Field {
    let index_bits: [bool; LEVELS] = index.to_le_bits();

    let mut current = leaf;
    for i in 0..LEVELS {
        let (left, right) = if index_bits[i] {
            (siblings[i], current)
        } else {
            (current, siblings[i])
        };
        current = hash_2([left, right]);
    }
    current
}

// Public inputs order: root, nullifier_hash, recipient, relayer, fee.
fn main(
    nullifier: Field,
    secret: Field,
    path_siblings: [Field; LEVELS],
    path_index: Field,
    root: pub Field,
    nullifier_hash: pub Field,
    recipient: pub Field,
    relayer: pub Field,
    fee: pub Field,
) {
    let commitment = hash_2([nullifier, secret]);
    assert(hash_1([nullifier]) == nullifier_hash);
    assert(compute_root(commitment, path_siblings, path_index) == root);

    // Bind recipient, relayer and fee as public inputs.
    let _ = recipient * relayer * fee;
}

fn single_leaf_tree(nullifier: Field, secret: Field) -> ([Field; LEVELS], Field) {
    let mut siblings = [0; LEVELS];
    let mut zero = 0;
    let mut root = hash_2([nullifier, secret]);
    for i in 0..LEVELS {
        siblings[i] = zero;
        root = hash_2([root, zero]);
        zero = hash_2([zero, zero]);
    }
    (siblings, root)
}

#[test]
fn test_single_leaf() {
    let (siblings, root) = single_leaf_tree(1, 2);
    main(1, 2, siblings, 0, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_secret() {
    let (siblings, root) = single_leaf_tree(1, 2);
    main(1, 999, siblings, 0, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_sibling() {
    let (mut siblings, root) = single_leaf_tree(1, 2);
    siblings[0] = 42;
    main(1, 2, siblings, 0, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_nullifier_hash() {
    let (siblings, root) = single_leaf_tree(1, 2);
    main(1, 2, siblings, 0, root, hash_1([999]), 3, 4, 5);
}
