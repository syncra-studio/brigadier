//! A map with pair keys, as JSON can hold it: a list of `[key, value]`.

use serde::{Deserialize, Deserializer, Serializer};
use std::collections::HashMap;

type Keys = HashMap<(String, String), usize>;

pub fn serialize<S: Serializer>(keys: &Keys, s: S) -> Result<S::Ok, S::Error> {
    s.collect_seq(keys.iter())
}

pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Keys, D::Error> {
    Ok(Vec::<((String, String), usize)>::deserialize(d)?
        .into_iter()
        .collect())
}
