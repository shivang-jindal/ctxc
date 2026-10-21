//! Engine implementation for the mini repo.

/// Engine configuration.
pub struct EngineConfig {
    pub iterations: u32,
}

/// Run the engine for a number of iterations.
pub fn run_engine(iterations: u32) -> u32 {
    let config = EngineConfig { iterations };
    config.iterations
}
