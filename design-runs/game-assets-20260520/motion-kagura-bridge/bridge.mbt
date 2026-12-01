///|
pub fn runtime_frame_budget(elapsed_ms : Double) -> Int32 {
  let state = @kagura.initial_fixed_step_state()
  let config = @kagura.new_fixed_step_config(60, 4)
  let result = @kagura.step_fixed_timestep(state, elapsed_ms, config)
  result.updates
}
