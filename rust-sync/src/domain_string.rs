//! Serde field adapter for the dependency-free types in ashbal_common::ids.
use ashbal_common::ids::IdError;
use serde::{Deserialize, Deserializer, Serializer, de::Error};

pub fn serialize<S: Serializer>(
    value: &impl std::fmt::Display,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

pub fn deserialize<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: TryFrom<String, Error = IdError>,
{
    T::try_from(String::deserialize(deserializer)?).map_err(D::Error::custom)
}
